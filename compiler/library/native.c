#ifdef __APPLE__
#include <dispatch/dispatch.h>
#include <errno.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
// Link what this needs from here, whatever the link command
// says: Network.framework, and the ObjC runtime its objects
// and blocks use.
__asm__(".linker_option \"-framework\", \"Network\"");
__asm__(".linker_option \"-lobjc\"");

// The few Network.framework calls this uses, declared here rather
// than through <Network/Network.h>: that header pulls in MacTypes,
// whose `Point`/`Size`/`Rect` typedefs collide with user structs
// of those names in every program that links the library. The
// objects are opaque pointers; the enum values are the SDK's.
typedef void *nw_connection_t;
typedef void *nw_endpoint_t;
typedef void *nw_parameters_t;
typedef void *nw_error_t;
typedef void *nw_content_context_t;
typedef int nw_connection_state_t;
enum {
	nw_connection_state_waiting = 1,
	nw_connection_state_ready = 3,
	nw_connection_state_failed = 4,
};
enum {
	nw_error_domain_dns = 2,
	nw_error_domain_tls = 3,
};
extern void (^_nw_parameters_configure_protocol_default_configuration)(void *options);
extern nw_content_context_t _nw_content_context_default_message;
extern nw_endpoint_t nw_endpoint_create_host(const char *hostname, const char *port);
extern nw_parameters_t nw_parameters_create_secure_tcp(void (^configure_tls)(void *options), void (^configure_tcp)(void *options));
extern nw_connection_t nw_connection_create(nw_endpoint_t endpoint, nw_parameters_t parameters);
extern void nw_connection_set_queue(nw_connection_t connection, dispatch_queue_t queue);
extern void nw_connection_set_state_changed_handler(nw_connection_t connection, void (^handler)(nw_connection_state_t state, nw_error_t error));
extern void nw_connection_start(nw_connection_t connection);
extern void nw_connection_cancel(nw_connection_t connection);
extern void nw_connection_send(nw_connection_t connection, dispatch_data_t content, nw_content_context_t context, bool is_complete, void (^completion)(nw_error_t error));
extern void nw_connection_receive(nw_connection_t connection, uint32_t minimum_incomplete_length, uint32_t maximum_length, void (^completion)(dispatch_data_t content, nw_content_context_t context, bool is_complete, nw_error_t error));
extern int nw_error_get_error_domain(nw_error_t error);
extern void nw_release(void *object);

#include <fcntl.h>
#include <poll.h>
#include <pthread.h>

typedef struct nomen_tls {
	_Atomic long long refs;      // the Tls value, the state handler, and each callback still to run
	nw_connection_t conn;
	dispatch_queue_t queue;
	int pipe_r, pipe_w;
	_Atomic int flag;
	_Atomic int failed;     // a wait timed out (or was cancelled): the connection is done
	_Atomic int send_ok;
	int err;
	long long deadline;     // monotonic ms bounding every wait, 0 for none
	pthread_mutex_t mu;     // guards buf/len/eof against the receive callback
	char *buf;
	long long len, cap;
	int eof;
} nomen_tls;

// A callback finished: record it and wake the waiter.
static void nomen_tls_signal(nomen_tls *t) {
	atomic_store(&t->flag, 1);
	char b = 1;
	(void)write(t->pipe_w, &b, 1);
}

// Drop a reference; the last one frees the connection. Callbacks
// hold one each, so a wait that timed out can't leave a callback
// writing into freed memory.
static void nomen_tls_release(nomen_tls *t) {
	if (atomic_fetch_sub(&t->refs, 1) != 1) return;
	if (t->conn) nw_release(t->conn);
	if (t->queue) dispatch_release(t->queue);
	if (t->pipe_r >= 0) close(t->pipe_r);
	if (t->pipe_w >= 0) close(t->pipe_w);
	pthread_mutex_destroy(&t->mu);
	free(t->buf);
	free(t);
}

// Give up on the connection: later operations fail at once, and the
// cancel makes the outstanding callbacks run (and release).
static void nomen_tls_fail(nomen_tls *t) {
	if (atomic_exchange(&t->failed, 1)) return;
	if (t->conn) nw_connection_cancel(t->conn);
}

// Wait (parking a coroutine) until a callback signals. 0 when the deadline
// passed (err 8) or the task was cancelled; either ends the connection.
static int nomen_tls_wait(nomen_tls *t) {
	while (!atomic_load(&t->flag)) {
		int ready = __nomen_io_wait_until(t->pipe_r, 0, t->deadline);
		if (ready <= 0) {
			if (ready < 0) t->err = 8;
			nomen_tls_fail(t);
			return 0;
		}
		char b[16];
		(void)read(t->pipe_r, b, sizeof(b));
	}
	atomic_store(&t->flag, 0);
	return 1;
}

static int nomen_tls_error_code(nw_error_t e) {
	if (!e) return 3;
	switch (nw_error_get_error_domain(e)) {
		case nw_error_domain_dns: return 1;
		case nw_error_domain_tls: return 7;
		default: return 3;
	}
}

static nomen_tls *nomen_tls_open(const char *host, long long port, int fd, long long deadline) {
	(void)fd;
	nomen_tls *t = calloc(1, sizeof(nomen_tls));
	t->refs = 1;
	t->deadline = deadline;
	pthread_mutex_init(&t->mu, NULL);
	int fds[2];
	if (pipe(fds) != 0) {
		t->pipe_r = t->pipe_w = -1;
		t->err = 2;
		return t;
	}
	// (`close` drains it.)
	fcntl(fds[0], F_SETFL, fcntl(fds[0], F_GETFL, 0) | O_NONBLOCK);
	t->pipe_r = fds[0];
	t->pipe_w = fds[1];
	char portstr[16];
	snprintf(portstr, sizeof(portstr), "%lld", port);
	nw_endpoint_t ep = nw_endpoint_create_host(host, portstr);
	nw_parameters_t params = nw_parameters_create_secure_tcp(
		_nw_parameters_configure_protocol_default_configuration,
		_nw_parameters_configure_protocol_default_configuration);
	t->conn = nw_connection_create(ep, params);
	nw_release(ep);
	nw_release(params);
	t->queue = dispatch_queue_create("nomen.tls", DISPATCH_QUEUE_SERIAL);
	nw_connection_set_queue(t->conn, t->queue);
	__block int settled = 0;
	// The handler's reference goes when the connection reports
	// `cancelled` (5), its last state.
	atomic_fetch_add(&t->refs, 1);
	nw_connection_set_state_changed_handler(t->conn, ^(nw_connection_state_t state, nw_error_t error) {
		if (state == 5) {
			nomen_tls_signal(t);
			nomen_tls_release(t);
			return;
		}
		if (settled) return;
		if (state == nw_connection_state_ready) {
			settled = 1;
			t->err = 0;
			nomen_tls_signal(t);
		} else if (state == nw_connection_state_failed || state == nw_connection_state_waiting) {
			// `waiting` means no route right now (refused, no
			// network): report it rather than wait forever.
			settled = 1;
			t->err = nomen_tls_error_code(error);
			nomen_tls_signal(t);
		}
	});
	nw_connection_start(t->conn);
	if (!nomen_tls_wait(t) && t->err != 8) t->err = 3;
	return t;
}

static int nomen_tls_send(nomen_tls *t, const char *p, long long n) {
	if (atomic_load(&t->failed)) return 0;
	dispatch_data_t d = dispatch_data_create(p, (size_t)n, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
	atomic_store(&t->send_ok, 0);
	atomic_fetch_add(&t->refs, 1);
	nw_connection_send(t->conn, d, _nw_content_context_default_message, true, ^(nw_error_t error) {
		atomic_store(&t->send_ok, error == NULL);
		nomen_tls_signal(t);
		nomen_tls_release(t);
	});
	dispatch_release(d);
	if (!nomen_tls_wait(t)) return 0;
	return atomic_load(&t->send_ok);
}

static void nomen_tls_append(nomen_tls *t, const void *p, size_t n) {
	if (t->len + (long long)n + 1 > t->cap) {
		long long cap = t->cap ? t->cap : 4096;
		while (cap < t->len + (long long)n + 1) cap *= 2;
		t->buf = realloc(t->buf, (size_t)cap);
		t->cap = cap;
	}
	memcpy(t->buf + t->len, p, n);
	t->len += (long long)n;
}

// Everything until the peer closes, or what had arrived when the
// deadline passed.
static char *nomen_tls_recv_all(nomen_tls *t, long long *out_len) {
	for (;;) {
		pthread_mutex_lock(&t->mu);
		int eof = t->eof;
		pthread_mutex_unlock(&t->mu);
		if (eof || atomic_load(&t->failed)) break;
		atomic_fetch_add(&t->refs, 1);
		nw_connection_receive(t->conn, 1, UINT32_MAX, ^(dispatch_data_t content, nw_content_context_t context, bool complete, nw_error_t error) {
			(void)context;
			pthread_mutex_lock(&t->mu);
			if (content) {
				dispatch_data_apply(content, ^bool(dispatch_data_t region, size_t offset, const void *bytes, size_t size) {
					(void)region;
					(void)offset;
					nomen_tls_append(t, bytes, size);
					return true;
				});
			}
			if (complete || error || !content) t->eof = 1;
			pthread_mutex_unlock(&t->mu);
			nomen_tls_signal(t);
			nomen_tls_release(t);
		});
		if (!nomen_tls_wait(t)) break;
	}
	pthread_mutex_lock(&t->mu);
	char *r = malloc((size_t)t->len + 1);
	long long n = t->len;
	if (n > 0) memcpy(r, t->buf, (size_t)n);
	r[n] = 0;
	t->len = 0;
	pthread_mutex_unlock(&t->mu);
	*out_len = n;
	return r;
}

static void nomen_tls_drain(int fd) {
	char b[64];
	while (read(fd, b, sizeof(b)) > 0) {}
}

// Wait (briefly, polling `pipe_r`, which every callback signals)
// until only the caller's reference to an object is left: a cancel
// runs its callbacks on the object's queue, and the memory should
// be gone when close returns, not some time after.
static void nomen_tls_await_last_ref(_Atomic long long *refs, int pipe_r) {
	for (int i = 0; i < 100 && atomic_load(refs) > 1; i++) {
		struct pollfd p = { pipe_r, POLLIN, 0 };
		poll(&p, 1, 20);
		nomen_tls_drain(pipe_r);
	}
}

static void nomen_tls_close(nomen_tls *t) {
	if (!t) return;
	// Without a connection (the pipe failed) no handler holds a
	// reference; with one, the cancel lets the handler release.
	if (t->conn) {
		nomen_tls_fail(t);
		nomen_tls_await_last_ref(&t->refs, t->pipe_r);
	}
	nomen_tls_release(t);
}

// ---- server side: a Network.framework listener ----
//
// The listener owns the listening socket and runs TLS (1.2 and 1.3)
// on its own queue. Its new-connection handler queues each
// connection and writes a byte to a pipe; `accept` parks a fiber on
// that pipe like any other fd. Each session works the same way: a
// receive or send is started, and its completion fills the session
// and signals the session's pipe, which the fiber waits on (with the
// connection's deadline). Callbacks hold a reference, so a session
// outlives a wait that timed out until its last callback has run.
// The certificate and key load through Security; declared by hand
// for the same MacTypes reason as above.
__asm__(".linker_option \"-framework\", \"Security\"");
__asm__(".linker_option \"-framework\", \"CoreFoundation\"");
#include <pthread.h>
typedef const void *nomen_cf_t;
typedef long long nomen_cf_index;
typedef struct { nomen_cf_index version; void *a, *b, *c, *d; } nomen_cf_array_callbacks;
typedef struct { nomen_cf_index version; void *a, *b, *c, *d, *e; } nomen_cf_dict_key_callbacks;
typedef struct { nomen_cf_index version; void *a, *b, *c, *d; } nomen_cf_dict_value_callbacks;
extern const nomen_cf_array_callbacks nomen_kCFTypeArrayCallBacks __asm__("_kCFTypeArrayCallBacks");
extern const nomen_cf_dict_key_callbacks nomen_kCFTypeDictionaryKeyCallBacks __asm__("_kCFTypeDictionaryKeyCallBacks");
extern const nomen_cf_dict_value_callbacks nomen_kCFTypeDictionaryValueCallBacks __asm__("_kCFTypeDictionaryValueCallBacks");
extern nomen_cf_t nomen_CFDataCreate(nomen_cf_t, const unsigned char *, nomen_cf_index) __asm__("_CFDataCreate");
extern nomen_cf_t nomen_CFArrayCreate(nomen_cf_t, const void **, nomen_cf_index, const nomen_cf_array_callbacks *) __asm__("_CFArrayCreate");
extern nomen_cf_index nomen_CFArrayGetCount(nomen_cf_t) __asm__("_CFArrayGetCount");
extern const void *nomen_CFArrayGetValueAtIndex(nomen_cf_t, nomen_cf_index) __asm__("_CFArrayGetValueAtIndex");
extern nomen_cf_t nomen_CFDictionaryCreate(nomen_cf_t, const void **, const void **, nomen_cf_index,
	const nomen_cf_dict_key_callbacks *, const nomen_cf_dict_value_callbacks *) __asm__("_CFDictionaryCreate");
extern unsigned long long nomen_CFGetTypeID(nomen_cf_t) __asm__("_CFGetTypeID");
extern void nomen_CFRelease(nomen_cf_t) __asm__("_CFRelease");
extern unsigned long long nomen_SecCertificateGetTypeID(void) __asm__("_SecCertificateGetTypeID");
extern unsigned long long nomen_SecKeyGetTypeID(void) __asm__("_SecKeyGetTypeID");
extern const nomen_cf_t nomen_kSecAttrKeyType __asm__("_kSecAttrKeyType");
extern const nomen_cf_t nomen_kSecAttrKeyTypeECSECPrimeRandom __asm__("_kSecAttrKeyTypeECSECPrimeRandom");
extern const nomen_cf_t nomen_kSecAttrKeyClass __asm__("_kSecAttrKeyClass");
extern const nomen_cf_t nomen_kSecAttrKeyClassPrivate __asm__("_kSecAttrKeyClassPrivate");
extern int nomen_SecItemImport(nomen_cf_t data, nomen_cf_t ext, uint32_t *format, uint32_t *type,
	uint32_t flags, const void *params, void *keychain, nomen_cf_t *out) __asm__("_SecItemImport");
extern nomen_cf_t nomen_SecKeyCreateWithData(nomen_cf_t data, nomen_cf_t attributes, void **error) __asm__("_SecKeyCreateWithData");
extern nomen_cf_t nomen_SecIdentityCreate(nomen_cf_t allocator, nomen_cf_t certificate, nomen_cf_t key) __asm__("_SecIdentityCreate");
typedef void *nomen_nw_listener_t;
typedef void *nomen_sec_identity_t;
typedef int nomen_nw_listener_state_t;
enum {
	nomen_nw_listener_state_ready = 2,
	nomen_nw_listener_state_failed = 3,
	nomen_nw_listener_state_cancelled = 4,
};
enum { nomen_nw_connection_state_cancelled = 5 };
extern void *nomen_nw_tls_copy_sec_protocol_options(void *options) __asm__("_nw_tls_copy_sec_protocol_options");
extern void nomen_sec_protocol_options_set_local_identity(void *options, nomen_sec_identity_t identity) __asm__("_sec_protocol_options_set_local_identity");
extern nomen_sec_identity_t nomen_sec_identity_create(nomen_cf_t identity) __asm__("_sec_identity_create");
extern nomen_sec_identity_t nomen_sec_identity_create_with_certificates(nomen_cf_t identity, nomen_cf_t certificates) __asm__("_sec_identity_create_with_certificates");
extern void nomen_sec_release(void *object) __asm__("_sec_release");
extern void nw_parameters_set_reuse_local_address(nw_parameters_t parameters, bool reuse);
extern nomen_nw_listener_t nw_listener_create_with_port(const char *port, nw_parameters_t parameters);
extern void nw_listener_set_queue(nomen_nw_listener_t listener, dispatch_queue_t queue);
extern void nw_listener_set_state_changed_handler(nomen_nw_listener_t listener, void (^handler)(nomen_nw_listener_state_t state, nw_error_t error));
extern void nw_listener_set_new_connection_handler(nomen_nw_listener_t listener, void (^handler)(nw_connection_t connection));
extern void nw_listener_start(nomen_nw_listener_t listener);
extern void nw_listener_cancel(nomen_nw_listener_t listener);
extern void *nw_retain(void *object);

typedef struct nomen_tls_server {
	_Atomic long long refs;            // the HttpServer, and the listener while it runs
	nomen_sec_identity_t identity; // the certificate chain and key
	nomen_nw_listener_t listener;
	dispatch_queue_t queue;
	int pipe_r, pipe_w;            // signalled on a state change or a new connection
	_Atomic int state;             // 0 starting, 1 ready, -1 failed
	pthread_mutex_t mu;            // guards `pending`
	nw_connection_t *pending;      // accepted, not yet taken by `accept`
	int npending, cap;
} nomen_tls_server;

typedef struct nomen_tls_session {
	_Atomic long long refs;      // the HttpConnection, and each callback still to run
	nw_connection_t conn;
	dispatch_queue_t queue;
	int pipe_r, pipe_w;     // signalled by every callback
	_Atomic int state;      // 0 handshaking, 1 ready, -1 failed or closed
	_Atomic int recv_done, send_done, send_ok;
	int recv_pending;       // a receive is out (it may outlive a timed-out wait)
	long long deadline;     // monotonic ms bounding every wait, 0 for none
	pthread_mutex_t mu;     // guards buf/len/eof against the receive callback
	char *buf;
	long long len, cap;
	int eof;
} nomen_tls_session;

static int nomen_tls_pipe(int *r, int *w);
static void nomen_tls_server_release(nomen_tls_server *s);

static int nomen_tls_b64(int c) {
	if (c >= 'A' && c <= 'Z') return c - 'A';
	if (c >= 'a' && c <= 'z') return c - 'a' + 26;
	if (c >= '0' && c <= '9') return c - '0' + 52;
	if (c == '+') return 62;
	if (c == '/') return 63;
	return -1;
}

// The DER bytes of the first PEM block labelled `label`, or NULL.
static unsigned char *nomen_tls_pem_der(const char *pem, const char *label, long long *out) {
	char begin[64];
	snprintf(begin, sizeof(begin), "-----BEGIN %s-----", label);
	const char *p = strstr(pem, begin);
	if (!p) return NULL;
	p += strlen(begin);
	const char *end = strstr(p, "-----END");
	if (!end) return NULL;
	unsigned char *der = malloc((size_t)(end - p) + 1);
	long long len = 0;
	int acc = 0, bits = 0;
	for (; p < end; p++) {
		int v = nomen_tls_b64((unsigned char)*p);
		if (v < 0) continue;
		acc = (acc << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			der[len++] = (unsigned char)((acc >> bits) & 0xff);
		}
	}
	*out = len;
	return der;
}

// One DER TLV at *p (bounded by end): its tag, value and length.
static const unsigned char *nomen_tls_der(const unsigned char **p, const unsigned char *end, int *tag, long long *len) {
	if (*p + 2 > end) return NULL;
	*tag = *(*p)++;
	long long l = *(*p)++;
	if (l & 0x80) {
		int k = (int)(l & 0x7f);
		if (k < 1 || k > 4 || *p + k > end) return NULL;
		l = 0;
		while (k--) l = (l << 8) | *(*p)++;
	}
	if (*p + l > end) return NULL;
	const unsigned char *v = *p;
	*p += l;
	*len = l;
	return v;
}

// A PKCS#8 EC private key (`BEGIN PRIVATE KEY`, what certbot and
// `openssl genpkey` write) — which nomen_SecItemImport doesn't read —
// as a SecKey, through its X9.63 form (04 || X || Y || K).
static nomen_cf_t nomen_tls_pkcs8_ec_key(const char *pem) {
	long long n = 0;
	unsigned char *der = nomen_tls_pem_der(pem, "PRIVATE KEY", &n);
	if (!der) return NULL;
	nomen_cf_t key = NULL;
	const unsigned char *p = der, *end = der + n, *v, *k, *pub = NULL;
	int tag;
	long long len, klen = 0, plen = 0;
	static const unsigned char ec_oid[] = { 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01 };
	if (!(v = nomen_tls_der(&p, end, &tag, &len)) || tag != 0x30) goto done;
	p = v;
	end = v + len;
	if (!nomen_tls_der(&p, end, &tag, &len) || tag != 0x02) goto done;
	if (!(v = nomen_tls_der(&p, end, &tag, &len)) || tag != 0x30) goto done;
	{
		const unsigned char *q = v, *o;
		long long ol;
		int ot;
		if (!(o = nomen_tls_der(&q, v + len, &ot, &ol)) || ot != 0x06 || ol != 7 || memcmp(o, ec_oid, 7)) goto done;
	}
	if (!(v = nomen_tls_der(&p, end, &tag, &len)) || tag != 0x04) goto done;
	p = v;
	end = v + len;
	if (!(v = nomen_tls_der(&p, end, &tag, &len)) || tag != 0x30) goto done;
	p = v;
	end = v + len;
	if (!nomen_tls_der(&p, end, &tag, &len) || tag != 0x02) goto done;
	if (!(k = nomen_tls_der(&p, end, &tag, &klen)) || tag != 0x04) goto done;
	while (p < end) {
		if (!(v = nomen_tls_der(&p, end, &tag, &len))) goto done;
		if (tag == 0xa1) {
			const unsigned char *q = v, *b;
			int bt;
			long long bl;
			if (!(b = nomen_tls_der(&q, v + len, &bt, &bl)) || bt != 0x03 || bl < 2 || b[0] != 0) goto done;
			pub = b + 1;
			plen = bl - 1;
		}
	}
	if (!pub || pub[0] != 0x04) goto done;
	{
		unsigned char *x = malloc((size_t)(plen + klen));
		memcpy(x, pub, (size_t)plen);
		memcpy(x + plen, k, (size_t)klen);
		nomen_cf_t data = nomen_CFDataCreate(NULL, x, plen + klen);
		free(x);
		const void *keys[] = { nomen_kSecAttrKeyType, nomen_kSecAttrKeyClass };
		const void *vals[] = { nomen_kSecAttrKeyTypeECSECPrimeRandom, nomen_kSecAttrKeyClassPrivate };
		nomen_cf_t attrs = nomen_CFDictionaryCreate(NULL, keys, vals, 2, &nomen_kCFTypeDictionaryKeyCallBacks, &nomen_kCFTypeDictionaryValueCallBacks);
		key = nomen_SecKeyCreateWithData(data, attrs, NULL);
		nomen_CFRelease(attrs);
		nomen_CFRelease(data);
	}
done:
	free(der);
	return key;
}

// A file's bytes, NUL-terminated (NULL if it can't be read).
static char *nomen_tls_read_file(const char *path, long long *out) {
	FILE *f = fopen(path, "rb");
	if (!f) return NULL;
	fseek(f, 0, SEEK_END);
	long long n = ftell(f);
	fseek(f, 0, SEEK_SET);
	char *b = malloc((size_t)(n > 0 ? n : 0) + 1);
	long long got = n > 0 ? (long long)fread(b, 1, (size_t)n, f) : 0;
	fclose(f);
	b[got] = 0;
	*out = got;
	return b;
}

// Load a PEM certificate chain (the server's certificate first) and
// its private key. NULL if either can't be read or they don't match.
static nomen_tls_server *nomen_tls_server_new(const char *cert_path, const char *key_path) {
	long long cn = 0, kn = 0;
	char *cert_pem = nomen_tls_read_file(cert_path, &cn);
	char *key_pem = nomen_tls_read_file(key_path, &kn);
	nomen_tls_server *s = NULL;
	nomen_cf_t cert_items = NULL, key_items = NULL, key = NULL, identity = NULL;
	if (!cert_pem || !key_pem) goto done;
	{
		nomen_cf_t data = nomen_CFDataCreate(NULL, (const unsigned char *)cert_pem, cn);
		uint32_t format = 0, type = 0;
		int st = nomen_SecItemImport(data, NULL, &format, &type, 0, NULL, NULL, &cert_items);
		nomen_CFRelease(data);
		if (st != 0 || !cert_items || nomen_CFArrayGetCount(cert_items) < 1) goto done;
	}
	{
		nomen_cf_t data = nomen_CFDataCreate(NULL, (const unsigned char *)key_pem, kn);
		uint32_t format = 0, type = 0;
		int st = nomen_SecItemImport(data, NULL, &format, &type, 0, NULL, NULL, &key_items);
		nomen_CFRelease(data);
		if (st == 0 && key_items && nomen_CFArrayGetCount(key_items) > 0) {
			key = nomen_CFArrayGetValueAtIndex(key_items, 0);
			if (nomen_CFGetTypeID(key) != nomen_SecKeyGetTypeID()) key = NULL;
		} else {
			key = nomen_tls_pkcs8_ec_key(key_pem);
			if (key_items) nomen_CFRelease(key_items);
			key_items = key; // released below
		}
	}
	if (!key) goto done;
	{
		nomen_cf_t leaf = nomen_CFArrayGetValueAtIndex(cert_items, 0);
		if (nomen_CFGetTypeID(leaf) != nomen_SecCertificateGetTypeID()) goto done;
		identity = nomen_SecIdentityCreate(NULL, leaf, key);
	}
	if (!identity) goto done;
	{
		// The identity, with any intermediate certificates to send after it.
		nomen_cf_index count = nomen_CFArrayGetCount(cert_items);
		nomen_sec_identity_t sid = NULL;
		if (count > 1) {
			const void **vals = malloc(sizeof(void *) * (size_t)count);
			for (nomen_cf_index i = 1; i < count; i++) vals[i - 1] = nomen_CFArrayGetValueAtIndex(cert_items, i);
			nomen_cf_t chain = nomen_CFArrayCreate(NULL, vals, count - 1, &nomen_kCFTypeArrayCallBacks);
			free(vals);
			sid = nomen_sec_identity_create_with_certificates(identity, chain);
			nomen_CFRelease(chain);
		} else {
			sid = nomen_sec_identity_create(identity);
		}
		if (!sid) goto done;
		s = calloc(1, sizeof(nomen_tls_server));
		s->refs = 1;
		s->identity = sid;
		s->pipe_r = s->pipe_w = -1;
		pthread_mutex_init(&s->mu, NULL);
		if (!nomen_tls_pipe(&s->pipe_r, &s->pipe_w)) {
			nomen_tls_server_release(s);
			s = NULL;
		}
	}
done:
	if (identity) nomen_CFRelease(identity);
	if (key_items) nomen_CFRelease(key_items);
	if (cert_items) nomen_CFRelease(cert_items);
	free(cert_pem);
	free(key_pem);
	return s;
}

// A non-blocking pipe, both ends; 0 on failure.
static int nomen_tls_pipe(int *r, int *w) {
	int fds[2];
	if (pipe(fds) != 0) return 0;
	fcntl(fds[0], F_SETFL, fcntl(fds[0], F_GETFL, 0) | O_NONBLOCK);
	fcntl(fds[1], F_SETFL, fcntl(fds[1], F_GETFL, 0) | O_NONBLOCK);
	*r = fds[0];
	*w = fds[1];
	return 1;
}

static void nomen_tls_poke(int fd) {
	char b = 1;
	(void)write(fd, &b, 1);
}

static void nomen_tls_server_release(nomen_tls_server *s) {
	if (!s || atomic_fetch_sub(&s->refs, 1) != 1) return;
	for (int i = 0; i < s->npending; i++) {
		nw_connection_cancel(s->pending[i]);
		nw_release(s->pending[i]);
	}
	free(s->pending);
	if (s->listener) nw_release(s->listener);
	if (s->queue) dispatch_release(s->queue);
	if (s->identity) nomen_sec_release(s->identity);
	if (s->pipe_r >= 0) close(s->pipe_r);
	if (s->pipe_w >= 0) close(s->pipe_w);
	pthread_mutex_destroy(&s->mu);
	free(s);
}

// The HttpServer lets go: stop listening (the listener's cancelled
// state drops its own reference) and drop the server's.
static void nomen_tls_server_close(nomen_tls_server *s) {
	if (!s) return;
	if (s->listener) {
		nw_listener_cancel(s->listener);
		nomen_tls_await_last_ref(&s->refs, s->pipe_r);
	}
	nomen_tls_server_release(s);
}

// Listen on `port`. Returns an fd that reads ready when a connection
// is waiting (a dup of the signal pipe, which the caller owns and
// closes), or -1 when the port can't be bound.
static int nomen_tls_server_listen(nomen_tls_server *s, long long port) {
	if (s->listener) return -1;
	char portstr[16];
	snprintf(portstr, sizeof(portstr), "%lld", port);
	nomen_sec_identity_t identity = s->identity;
	nw_parameters_t params = nw_parameters_create_secure_tcp(^(void *tls_options) {
		void *sec = nomen_nw_tls_copy_sec_protocol_options(tls_options);
		nomen_sec_protocol_options_set_local_identity(sec, identity);
		nw_release(sec);
	}, _nw_parameters_configure_protocol_default_configuration);
	nw_parameters_set_reuse_local_address(params, true);
	s->listener = nw_listener_create_with_port(portstr, params);
	nw_release(params);
	if (!s->listener) return -1;
	s->queue = dispatch_queue_create("nomen.tls.listener", DISPATCH_QUEUE_SERIAL);
	nw_listener_set_queue(s->listener, s->queue);
	atomic_fetch_add(&s->refs, 1); // the handlers', until the cancelled state
	nw_listener_set_state_changed_handler(s->listener, ^(nomen_nw_listener_state_t state, nw_error_t error) {
		(void)error;
		if (state == nomen_nw_listener_state_ready) {
			atomic_store(&s->state, 1);
			nomen_tls_poke(s->pipe_w);
		} else if (state == nomen_nw_listener_state_failed) {
			atomic_store(&s->state, -1);
			nomen_tls_poke(s->pipe_w);
		} else if (state == nomen_nw_listener_state_cancelled) {
			nomen_tls_poke(s->pipe_w);
			nomen_tls_server_release(s);
		}
	});
	nw_listener_set_new_connection_handler(s->listener, ^(nw_connection_t conn) {
		pthread_mutex_lock(&s->mu);
		if (s->npending == s->cap) {
			s->cap = s->cap ? s->cap * 2 : 16;
			s->pending = realloc(s->pending, sizeof(nw_connection_t) * (size_t)s->cap);
		}
		s->pending[s->npending++] = nw_retain(conn);
		pthread_mutex_unlock(&s->mu);
		nomen_tls_poke(s->pipe_w);
	});
	nw_listener_start(s->listener);
	while (atomic_load(&s->state) == 0) {
		if (!__nomen_io_wait(s->pipe_r, 0)) break;
		nomen_tls_drain(s->pipe_r);
	}
	if (atomic_load(&s->state) != 1) {
		nw_listener_cancel(s->listener);
		return -1;
	}
	return dup(s->pipe_r);
}

static void nomen_tls_session_release(nomen_tls_session *t) {
	if (!t || atomic_fetch_sub(&t->refs, 1) != 1) return;
	nw_release(t->conn);
	dispatch_release(t->queue);
	close(t->pipe_r);
	close(t->pipe_w);
	pthread_mutex_destroy(&t->mu);
	free(t->buf);
	free(t);
}

// The next queued connection, started (its handshake runs on the
// session's queue while the caller carries on), or NULL when the
// wait was cancelled. `fd` is the listen fd `nomen_tls_server_listen`
// returned.
static nomen_tls_session *nomen_tls_server_accept(nomen_tls_server *s, int fd) {
	nw_connection_t conn = NULL;
	for (;;) {
		pthread_mutex_lock(&s->mu);
		if (s->npending > 0) {
			conn = s->pending[0];
			s->npending--;
			memmove(s->pending, s->pending + 1, sizeof(nw_connection_t) * (size_t)s->npending);
		}
		pthread_mutex_unlock(&s->mu);
		if (conn) break;
		if (!__nomen_io_wait(fd, 0)) return NULL;
		nomen_tls_drain(fd);
	}
	nomen_tls_session *t = calloc(1, sizeof(nomen_tls_session));
	if (!nomen_tls_pipe(&t->pipe_r, &t->pipe_w)) {
		nw_connection_cancel(conn);
		nw_release(conn);
		free(t);
		return NULL;
	}
	pthread_mutex_init(&t->mu, NULL);
	t->conn = conn;
	t->refs = 2; // the caller's, and the state handler's until cancelled
	t->queue = dispatch_queue_create("nomen.tls.session", DISPATCH_QUEUE_SERIAL);
	nw_connection_set_queue(conn, t->queue);
	nw_connection_set_state_changed_handler(conn, ^(nw_connection_state_t state, nw_error_t error) {
		(void)error;
		if (state == nw_connection_state_ready) {
			atomic_store(&t->state, 1);
			nomen_tls_poke(t->pipe_w);
		} else if (state == nw_connection_state_failed) {
			// A failed handshake (plain HTTP to the TLS port, a client
			// that rejects the certificate): cancel to close the socket.
			atomic_store(&t->state, -1);
			nomen_tls_poke(t->pipe_w);
			nw_connection_cancel(t->conn);
		} else if (state == nomen_nw_connection_state_cancelled) {
			atomic_store(&t->state, -1);
			nomen_tls_poke(t->pipe_w);
			nomen_tls_session_release(t);
		}
	});
	nw_connection_start(conn);
	return t;
}

// Sessions come from the listener on macOS (`nomen_tls_server_accept`),
// never from a socket Tcp accepted.
static nomen_tls_session *nomen_tls_session_new(nomen_tls_server *s, int fd) {
	(void)s;
	(void)fd;
	return NULL;
}

// A pipe fd standing in for the session's socket (HttpConnection's
// `fd`, for `is_open` and its close); -1 for no session.
static int nomen_tls_session_fd(nomen_tls_session *t) {
	return t ? dup(t->pipe_r) : -1;
}

// Wait for `*flag` (set by a callback). 0 when the deadline passed or
// the task was cancelled.
static int nomen_tls_session_wait(nomen_tls_session *t, _Atomic int *flag) {
	while (!atomic_load(flag)) {
		if (__nomen_io_wait_until(t->pipe_r, 0, t->deadline) <= 0) return 0;
		nomen_tls_drain(t->pipe_r);
	}
	return 1;
}

// The handshake has finished (1) or failed (0). A handshake that runs
// past the deadline fails the session for good, so a response sent
// after the timeout doesn't wait for it all over again.
static int nomen_tls_session_ready(nomen_tls_session *t) {
	while (atomic_load(&t->state) == 0) {
		if (__nomen_io_wait_until(t->pipe_r, 0, t->deadline) <= 0) {
			atomic_store(&t->state, -1);
			nw_connection_cancel(t->conn);
			return 0;
		}
		nomen_tls_drain(t->pipe_r);
	}
	return atomic_load(&t->state) > 0;
}

// Up to `max` bytes into `buf`; 0 at end of stream, on failure, or past
// the deadline.
static long long nomen_tls_session_recv(nomen_tls_session *t, char *buf, long long max) {
	if (!nomen_tls_session_ready(t)) return 0;
	for (;;) {
		pthread_mutex_lock(&t->mu);
		long long have = t->len;
		int eof = t->eof;
		if (have > 0) {
			long long n = have < max ? have : max;
			memcpy(buf, t->buf, (size_t)n);
			memmove(t->buf, t->buf + n, (size_t)(have - n));
			t->len -= n;
			pthread_mutex_unlock(&t->mu);
			return n;
		}
		pthread_mutex_unlock(&t->mu);
		if (eof || atomic_load(&t->state) < 0) return 0;
		if (!t->recv_pending) {
			t->recv_pending = 1;
			atomic_store(&t->recv_done, 0);
			atomic_fetch_add(&t->refs, 1);
			nw_connection_receive(t->conn, 1, 65536, ^(dispatch_data_t content, nw_content_context_t context, bool complete, nw_error_t error) {
				(void)context;
				pthread_mutex_lock(&t->mu);
				if (content) {
					dispatch_data_apply(content, ^bool(dispatch_data_t region, size_t offset, const void *bytes, size_t size) {
						(void)region;
						(void)offset;
						if (t->len + (long long)size > t->cap) {
							long long cap = t->cap ? t->cap : 16384;
							while (cap < t->len + (long long)size) cap *= 2;
							t->buf = realloc(t->buf, (size_t)cap);
							t->cap = cap;
						}
						memcpy(t->buf + t->len, bytes, size);
						t->len += (long long)size;
						return true;
					});
				}
				if (error || (complete && !content)) t->eof = 1;
				pthread_mutex_unlock(&t->mu);
				atomic_store(&t->recv_done, 1);
				nomen_tls_poke(t->pipe_w);
				nomen_tls_session_release(t);
			});
		}
		if (!nomen_tls_session_wait(t, &t->recv_done)) return 0;
		t->recv_pending = 0;
	}
}

static int nomen_tls_session_send(nomen_tls_session *t, const char *p, long long len) {
	if (!nomen_tls_session_ready(t)) return 0;
	if (len <= 0) return 1;
	dispatch_data_t d = dispatch_data_create(p, (size_t)len, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
	atomic_store(&t->send_done, 0);
	atomic_fetch_add(&t->refs, 1);
	nw_connection_send(t->conn, d, _nw_content_context_default_message, true, ^(nw_error_t error) {
		atomic_store(&t->send_ok, error == NULL);
		atomic_store(&t->send_done, 1);
		nomen_tls_poke(t->pipe_w);
		nomen_tls_session_release(t);
	});
	dispatch_release(d);
	if (!nomen_tls_session_wait(t, &t->send_done)) return 0;
	return atomic_load(&t->send_ok);
}

static void nomen_tls_session_close(nomen_tls_session *t) {
	if (!t) return;
	nw_connection_cancel(t->conn);
	nomen_tls_await_last_ref(&t->refs, t->pipe_r);
	nomen_tls_session_release(t);
}
#else
#include <dlfcn.h>
#include <errno.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

// OpenSSL 1.1+/3.x, loaded at run time.
static struct {
	int loaded; // 0 untried, 1 ok, -1 unavailable
	const void *(*TLS_client_method)(void);
	const void *(*TLS_server_method)(void);
	int (*SSL_CTX_use_certificate_chain_file)(void *, const char *);
	int (*SSL_CTX_use_PrivateKey_file)(void *, const char *, int);
	int (*SSL_CTX_check_private_key)(const void *);
	int (*SSL_accept)(void *);
	void *(*SSL_CTX_new)(const void *);
	int (*SSL_CTX_set_default_verify_paths)(void *);
	void (*SSL_CTX_set_verify)(void *, int, void *);
	void (*SSL_CTX_free)(void *);
	void *(*SSL_new)(void *);
	int (*SSL_set_fd)(void *, int);
	long long (*SSL_ctrl)(void *, int, long long, void *);
	int (*SSL_set1_host)(void *, const char *);
	int (*SSL_connect)(void *);
	int (*SSL_write)(void *, const void *, int);
	int (*SSL_read)(void *, void *, int);
	int (*SSL_get_error)(const void *, int);
	int (*SSL_shutdown)(void *);
	void (*SSL_free)(void *);
} nomen_ossl;

static int nomen_ossl_load(void) {
	if (nomen_ossl.loaded) return nomen_ossl.loaded > 0;
	const char *names[] = { getenv("NOMEN_LIBSSL"), "libssl.so.3", "libssl.so.1.1", "libssl.so" };
	void *lib = NULL;
	for (unsigned i = 0; i < sizeof(names) / sizeof(names[0]) && !lib; i++) {
		if (names[i]) lib = dlopen(names[i], RTLD_NOW);
	}
	nomen_ossl.loaded = -1;
	if (!lib) return 0;
	#define NOMEN_OSSL_SYM(name) if (!(*(void **)&nomen_ossl.name = dlsym(lib, #name))) return 0;
	NOMEN_OSSL_SYM(TLS_client_method)
	NOMEN_OSSL_SYM(TLS_server_method)
	NOMEN_OSSL_SYM(SSL_CTX_use_certificate_chain_file)
	NOMEN_OSSL_SYM(SSL_CTX_use_PrivateKey_file)
	NOMEN_OSSL_SYM(SSL_CTX_check_private_key)
	NOMEN_OSSL_SYM(SSL_accept)
	NOMEN_OSSL_SYM(SSL_CTX_new)
	NOMEN_OSSL_SYM(SSL_CTX_set_default_verify_paths)
	NOMEN_OSSL_SYM(SSL_CTX_set_verify)
	NOMEN_OSSL_SYM(SSL_CTX_free)
	NOMEN_OSSL_SYM(SSL_new)
	NOMEN_OSSL_SYM(SSL_set_fd)
	NOMEN_OSSL_SYM(SSL_ctrl)
	NOMEN_OSSL_SYM(SSL_set1_host)
	NOMEN_OSSL_SYM(SSL_connect)
	NOMEN_OSSL_SYM(SSL_write)
	NOMEN_OSSL_SYM(SSL_read)
	NOMEN_OSSL_SYM(SSL_get_error)
	NOMEN_OSSL_SYM(SSL_shutdown)
	NOMEN_OSSL_SYM(SSL_free)
	#undef NOMEN_OSSL_SYM
	nomen_ossl.loaded = 1;
	return 1;
}

// Wait for what OpenSSL asked for. 1 = retry, 0 = a real failure
// (or cancellation).
static int nomen_ossl_retry_until(void *ssl, int fd, int rc, long long deadline) {
	int e = nomen_ossl.SSL_get_error(ssl, rc);
	if (e == 2 /* SSL_ERROR_WANT_READ */) return __nomen_io_wait_until(fd, 0, deadline) > 0;
	if (e == 3 /* SSL_ERROR_WANT_WRITE */) return __nomen_io_wait_until(fd, 1, deadline) > 0;
	return 0;
}

typedef struct nomen_tls {
	void *ctx, *ssl;
	int fd;
	int err;
	long long deadline; // monotonic ms bounding every wait, 0 for none
} nomen_tls;

// A failed OpenSSL wait: past the deadline it's a timeout (err 8),
// which ends the connection.
static int nomen_tls_retry(nomen_tls *t, int rc) {
	if (nomen_ossl_retry_until(t->ssl, t->fd, rc, t->deadline)) return 1;
	if (t->deadline && __nomen_io_now_ms() >= t->deadline) t->err = 8;
	return 0;
}

// `fd` is a connected non-blocking socket; the handle owns it.
static nomen_tls *nomen_tls_open(const char *host, long long port, int fd, long long deadline) {
	(void)port;
	nomen_tls *t = calloc(1, sizeof(nomen_tls));
	t->fd = fd;
	t->err = 7;
	t->deadline = deadline;
	if (!nomen_ossl_load()) return t;
	t->ctx = nomen_ossl.SSL_CTX_new(nomen_ossl.TLS_client_method());
	if (!t->ctx) return t;
	nomen_ossl.SSL_CTX_set_default_verify_paths(t->ctx);
	nomen_ossl.SSL_CTX_set_verify(t->ctx, 1 /* SSL_VERIFY_PEER */, NULL);
	t->ssl = nomen_ossl.SSL_new(t->ctx);
	if (!t->ssl) return t;
	nomen_ossl.SSL_set_fd(t->ssl, fd);
	// SNI (SSL_set_tlsext_host_name is a macro over SSL_ctrl).
	nomen_ossl.SSL_ctrl(t->ssl, 55, 0, (void *)host);
	nomen_ossl.SSL_set1_host(t->ssl, host);
	for (;;) {
		int rc = nomen_ossl.SSL_connect(t->ssl);
		if (rc == 1) {
			t->err = 0;
			return t;
		}
		if (!nomen_tls_retry(t, rc)) return t;
	}
}

static int nomen_tls_send(nomen_tls *t, const char *p, long long n) {
	if (t->err) return 0;
	long long off = 0;
	while (off < n) {
		int rc = nomen_ossl.SSL_write(t->ssl, p + off, (int)(n - off));
		if (rc > 0) {
			off += rc;
			continue;
		}
		if (!nomen_tls_retry(t, rc)) return 0;
	}
	return 1;
}

static char *nomen_tls_recv_all(nomen_tls *t, long long *out_len) {
	long long len = 0, cap = 8192;
	char *buf = malloc((size_t)cap);
	for (;;) {
		if (len + 4097 > cap) {
			cap *= 2;
			buf = realloc(buf, (size_t)cap);
		}
		if (t->err) break;
		int rc = nomen_ossl.SSL_read(t->ssl, buf + len, 4096);
		if (rc > 0) {
			len += rc;
			continue;
		}
		if (!nomen_tls_retry(t, rc)) break;
	}
	buf[len] = 0;
	*out_len = len;
	return buf;
}

static void nomen_tls_close(nomen_tls *t) {
	if (!t) return;
	if (t->ssl) {
		nomen_ossl.SSL_shutdown(t->ssl);
		nomen_ossl.SSL_free(t->ssl);
	}
	if (t->ctx) nomen_ossl.SSL_CTX_free(t->ctx);
	if (t->fd >= 0) close(t->fd);
	free(t);
}

// ---- server side ----

typedef struct nomen_tls_server {
	_Atomic long long refs;
	void *ctx; // SSL_CTX with the certificate chain and key
} nomen_tls_server;

typedef struct nomen_tls_session {
	nomen_tls_server *server;
	void *ssl;
	int fd;
	int state; // 0 before the handshake, 1 ready, -1 failed or closed
	long long deadline; // monotonic ms bounding every wait, 0 for none
} nomen_tls_session;

// Load a PEM certificate chain (the server's certificate first) and
// its private key. NULL if libssl is missing, either file can't be
// read, or they don't match.
static nomen_tls_server *nomen_tls_server_new(const char *cert_path, const char *key_path) {
	if (!nomen_ossl_load()) return NULL;
	void *ctx = nomen_ossl.SSL_CTX_new(nomen_ossl.TLS_server_method());
	if (!ctx) return NULL;
	if (nomen_ossl.SSL_CTX_use_certificate_chain_file(ctx, cert_path) != 1 ||
		nomen_ossl.SSL_CTX_use_PrivateKey_file(ctx, key_path, 1 /* SSL_FILETYPE_PEM */) != 1 ||
		nomen_ossl.SSL_CTX_check_private_key(ctx) != 1) {
		nomen_ossl.SSL_CTX_free(ctx);
		return NULL;
	}
	nomen_tls_server *s = calloc(1, sizeof(nomen_tls_server));
	s->refs = 1;
	s->ctx = ctx;
	return s;
}

static void nomen_tls_server_release(nomen_tls_server *s) {
	if (!s || atomic_fetch_sub(&s->refs, 1) != 1) return;
	nomen_ossl.SSL_CTX_free(s->ctx);
	free(s);
}

// The HttpServer lets go. (Linux serves over Tcp's own listening
// socket, so there is no listener to stop.)
static void nomen_tls_server_close(nomen_tls_server *s) {
	nomen_tls_server_release(s);
}

// Listening and accepting go through Tcp on Linux; these are the
// macOS listener's entry points, unused here.
static int nomen_tls_server_listen(nomen_tls_server *s, long long port) {
	(void)s;
	(void)port;
	return -1;
}
static nomen_tls_session *nomen_tls_server_accept(nomen_tls_server *s, int fd) {
	(void)s;
	(void)fd;
	return NULL;
}
static int nomen_tls_session_fd(nomen_tls_session *t) {
	return t ? t->fd : -1;
}

// A session for an accepted socket; the handshake waits for its
// first read or write. The session keeps the server's context
// alive (a reference) but does not own the socket.
static nomen_tls_session *nomen_tls_session_new(nomen_tls_server *s, int fd) {
	nomen_tls_session *t = calloc(1, sizeof(nomen_tls_session));
	atomic_fetch_add(&s->refs, 1);
	t->server = s;
	t->fd = fd;
	return t;
}

// A TLS client opens with a handshake record (0x16). Anything else —
// plain HTTP sent to the HTTPS port — fails here at once; without
// the check the TLS library reads `GET /` as a record header with
// a huge length and waits for bytes that never come.
static int nomen_tls_peek_handshake(int fd, long long deadline) {
	for (;;) {
		unsigned char b = 0;
		ssize_t n = recv(fd, &b, 1, MSG_PEEK);
		if (n == 1) return b == 0x16;
		if (n == 0) return 0;
		if (errno == EINTR) continue;
		if (errno != EAGAIN && errno != EWOULDBLOCK) return 0;
		if (__nomen_io_wait_until(fd, 0, deadline) <= 0) return 0;
	}
}

static int nomen_tls_session_ready(nomen_tls_session *t) {
	if (t->state) return t->state > 0;
	t->state = -1;
	if (!nomen_tls_peek_handshake(t->fd, t->deadline)) return 0;
	t->ssl = nomen_ossl.SSL_new(t->server->ctx);
	if (!t->ssl) return 0;
	nomen_ossl.SSL_set_fd(t->ssl, t->fd);
	for (;;) {
		int rc = nomen_ossl.SSL_accept(t->ssl);
		if (rc == 1) break;
		if (!nomen_ossl_retry_until(t->ssl, t->fd, rc, t->deadline)) return 0;
	}
	t->state = 1;
	return 1;
}

// Up to `max` bytes into `buf`; 0 at end of stream or on failure.
static long long nomen_tls_session_recv(nomen_tls_session *t, char *buf, long long max) {
	if (!nomen_tls_session_ready(t)) return 0;
	for (;;) {
		int rc = nomen_ossl.SSL_read(t->ssl, buf, (int)(max > 1 << 30 ? 1 << 30 : max));
		if (rc > 0) return rc;
		if (!nomen_ossl_retry_until(t->ssl, t->fd, rc, t->deadline)) return 0;
	}
}

static int nomen_tls_session_send(nomen_tls_session *t, const char *p, long long len) {
	if (!nomen_tls_session_ready(t)) return 0;
	long long off = 0;
	while (off < len) {
		int rc = nomen_ossl.SSL_write(t->ssl, p + off, (int)(len - off));
		if (rc > 0) {
			off += rc;
			continue;
		}
		if (!nomen_ossl_retry_until(t->ssl, t->fd, rc, t->deadline)) return 0;
	}
	return 1;
}

static void nomen_tls_session_close(nomen_tls_session *t) {
	if (!t) return;
	if (t->ssl) {
		if (t->state > 0) nomen_ossl.SSL_shutdown(t->ssl);
		nomen_ossl.SSL_free(t->ssl);
	}
	nomen_tls_server_release(t->server);
	free(t);
}
#endif

static unsigned long long fast_c_Tls_open_handle_(char *host_ptr, long long host_len, long long port, long long fd, long long deadline) {
	nomen_string host = { host_ptr, host_len };
	// A NUL-terminated copy of the host for the C APIs.
	char *name = malloc((size_t)host.len + 1);
	memcpy(name, host.ptr, (size_t)host.len);
	name[host.len] = 0;
	nomen_tls *t = nomen_tls_open(name, port, (int)fd, (long long)deadline);
	free(name);
	return (unsigned long long)(uintptr_t)t;
}
unsigned long long fast_c_Tls_open_handle(char *host_ptr, long long host_len, long long port, long long fd, long long deadline) { return fast_c_Tls_open_handle_(host_ptr, host_len, port, fd, deadline); }

static long long fast_c_Tls_handle_error_(unsigned long long handle) {
	return ((nomen_tls *)(uintptr_t)handle)->err;
}
long long fast_c_Tls_handle_error(unsigned long long handle) { return fast_c_Tls_handle_error_(handle); }

static void fast_c_Tls_set_deadline_(unsigned long long handle, long long deadline) {
	((nomen_tls *)(uintptr_t)handle)->deadline = (long long)deadline;
}
void fast_c_Tls_set_deadline(unsigned long long handle, long long deadline) { fast_c_Tls_set_deadline_(handle, deadline); }

static long long fast_c_Tls_send_handle_(unsigned long long handle, char *data_ptr, long long data_len) {
	nomen_string data = { data_ptr, data_len };
	return nomen_tls_send((nomen_tls *)(uintptr_t)handle, data.ptr, data.len) != 0;
}
long long fast_c_Tls_send_handle(unsigned long long handle, char *data_ptr, long long data_len) { return fast_c_Tls_send_handle_(handle, data_ptr, data_len); }

static nomen_string fast_c_Tls_recv_all_handle_(unsigned long long handle) {
	long long n = 0;
	char *buf = nomen_tls_recv_all((nomen_tls *)(uintptr_t)handle, &n);
	return (nomen_string){ buf, n };
}
void fast_c_Tls_recv_all_handle(unsigned long long handle, nomen_string *to) { *to = fast_c_Tls_recv_all_handle_(handle); }

static void fast_c_Tls_close_handle_(unsigned long long handle) {
	if (handle) nomen_tls_close((nomen_tls *)(uintptr_t)handle);
}
void fast_c_Tls_close_handle(unsigned long long handle) { fast_c_Tls_close_handle_(handle); }

static unsigned long long fast_c_Tls_server_open_(char *cert_path_ptr, long long cert_path_len, char *key_path_ptr, long long key_path_len) {
	nomen_string cert_path = { cert_path_ptr, cert_path_len };
	nomen_string key_path = { key_path_ptr, key_path_len };
	char *cert = malloc((size_t)cert_path.len + 1);
	memcpy(cert, cert_path.ptr, (size_t)cert_path.len);
	cert[cert_path.len] = 0;
	char *key = malloc((size_t)key_path.len + 1);
	memcpy(key, key_path.ptr, (size_t)key_path.len);
	key[key_path.len] = 0;
	nomen_tls_server *s = nomen_tls_server_new(cert, key);
	free(cert);
	free(key);
	return (unsigned long long)(uintptr_t)s;
}
unsigned long long fast_c_Tls_server_open(char *cert_path_ptr, long long cert_path_len, char *key_path_ptr, long long key_path_len) { return fast_c_Tls_server_open_(cert_path_ptr, cert_path_len, key_path_ptr, key_path_len); }

static void fast_c_Tls_server_release_(unsigned long long server) {
	if (server) nomen_tls_server_close((nomen_tls_server *)(uintptr_t)server);
}
void fast_c_Tls_server_release(unsigned long long server) { fast_c_Tls_server_release_(server); }

static long long fast_c_Tls_server_listen_(unsigned long long server, long long port) {
	return nomen_tls_server_listen((nomen_tls_server *)(uintptr_t)server, (long long)port);
}
long long fast_c_Tls_server_listen(unsigned long long server, long long port) { return fast_c_Tls_server_listen_(server, port); }

static unsigned long long fast_c_Tls_server_accept_(unsigned long long server, long long fd) {
	return (unsigned long long)(uintptr_t)nomen_tls_server_accept((nomen_tls_server *)(uintptr_t)server, (int)fd);
}
unsigned long long fast_c_Tls_server_accept(unsigned long long server, long long fd) { return fast_c_Tls_server_accept_(server, fd); }

static long long fast_c_Tls_session_fd_(unsigned long long session) {
	return nomen_tls_session_fd((nomen_tls_session *)(uintptr_t)session);
}
long long fast_c_Tls_session_fd(unsigned long long session) { return fast_c_Tls_session_fd_(session); }

static unsigned long long fast_c_Tls_session_open_(unsigned long long server, long long fd) {
	return (unsigned long long)(uintptr_t)nomen_tls_session_new((nomen_tls_server *)(uintptr_t)server, (int)fd);
}
unsigned long long fast_c_Tls_session_open(unsigned long long server, long long fd) { return fast_c_Tls_session_open_(server, fd); }

static nomen_string fast_c_Tls_session_recv_(unsigned long long session, long long max) {
	long long cap = max > 0 ? max : 1;
	char *buf = malloc((size_t)cap + 1);
	long long n = nomen_tls_session_recv((nomen_tls_session *)(uintptr_t)session, buf, cap);
	buf[n] = 0;
	return (nomen_string){ buf, n };
}
void fast_c_Tls_session_recv(unsigned long long session, long long max, nomen_string *to) { *to = fast_c_Tls_session_recv_(session, max); }

static long long fast_c_Tls_session_send_(unsigned long long session, char *data_ptr, long long data_len) {
	nomen_string data = { data_ptr, data_len };
	return nomen_tls_session_send((nomen_tls_session *)(uintptr_t)session, data.ptr, data.len) != 0;
}
long long fast_c_Tls_session_send(unsigned long long session, char *data_ptr, long long data_len) { return fast_c_Tls_session_send_(session, data_ptr, data_len); }

static void fast_c_Tls_session_set_deadline_(unsigned long long session, long long deadline) {
	if (session) ((nomen_tls_session *)(uintptr_t)session)->deadline = (long long)deadline;
}
void fast_c_Tls_session_set_deadline(unsigned long long session, long long deadline) { fast_c_Tls_session_set_deadline_(session, deadline); }

static void fast_c_Tls_session_close_(unsigned long long session) {
	if (session) nomen_tls_session_close((nomen_tls_session *)(uintptr_t)session);
}
void fast_c_Tls_session_close(unsigned long long session) { fast_c_Tls_session_close_(session); }

#ifdef __APPLE__
__asm__(".linker_option \"-framework\", \"Security\"");
__asm__(".linker_option \"-framework\", \"CoreFoundation\"");
#include <stdlib.h>
#include <string.h>
extern const void *nomen_ec_CFDataCreate(const void *, const unsigned char *, long long) __asm__("_CFDataCreate");
extern long long nomen_ec_CFDataGetLength(const void *) __asm__("_CFDataGetLength");
extern const unsigned char *nomen_ec_CFDataGetBytePtr(const void *) __asm__("_CFDataGetBytePtr");
extern const void *nomen_ec_CFDictionaryCreate(const void *, const void **, const void **, long long,
	const void *, const void *) __asm__("_CFDictionaryCreate");
extern void nomen_ec_CFRelease(const void *) __asm__("_CFRelease");
extern const char nomen_ec_kCFTypeDictionaryKeyCallBacks[] __asm__("_kCFTypeDictionaryKeyCallBacks");
extern const char nomen_ec_kCFTypeDictionaryValueCallBacks[] __asm__("_kCFTypeDictionaryValueCallBacks");
extern const void *const nomen_ec_kSecAttrKeyType __asm__("_kSecAttrKeyType");
extern const void *const nomen_ec_kSecAttrKeyTypeECSECPrimeRandom __asm__("_kSecAttrKeyTypeECSECPrimeRandom");
extern const void *const nomen_ec_kSecAttrKeyClass __asm__("_kSecAttrKeyClass");
extern const void *const nomen_ec_kSecAttrKeyClassPrivate __asm__("_kSecAttrKeyClassPrivate");
extern const void *const nomen_ec_kSecAttrKeyClassPublic __asm__("_kSecAttrKeyClassPublic");
extern const void *const nomen_ec_kSecKeyAlgorithmECDSASignatureMessageX962SHA256
	__asm__("_kSecKeyAlgorithmECDSASignatureMessageX962SHA256");
extern const void *nomen_ec_SecKeyCreateWithData(const void *, const void *, void **) __asm__("_SecKeyCreateWithData");
extern const void *nomen_ec_SecKeyCreateSignature(const void *, const void *, const void *, void **)
	__asm__("_SecKeyCreateSignature");
extern unsigned char nomen_ec_SecKeyVerifySignature(const void *, const void *, const void *, const void *, void **)
	__asm__("_SecKeyVerifySignature");

// A SecKey from its X9.63 bytes: the point (public), or the
// point then the scalar (private).
static const void *nomen_ec_key(const char *bytes, long long len, int is_private) {
	const void *data = nomen_ec_CFDataCreate(NULL, (const unsigned char *)bytes, len);
	const void *keys[] = { nomen_ec_kSecAttrKeyType, nomen_ec_kSecAttrKeyClass };
	const void *vals[] = { nomen_ec_kSecAttrKeyTypeECSECPrimeRandom,
		is_private ? nomen_ec_kSecAttrKeyClassPrivate : nomen_ec_kSecAttrKeyClassPublic };
	const void *attrs = nomen_ec_CFDictionaryCreate(NULL, keys, vals, 2,
		nomen_ec_kCFTypeDictionaryKeyCallBacks, nomen_ec_kCFTypeDictionaryValueCallBacks);
	const void *key = nomen_ec_SecKeyCreateWithData(data, attrs, NULL);
	nomen_ec_CFRelease(attrs);
	nomen_ec_CFRelease(data);
	return key;
}

static char *nomen_ec_p256(int op, const char *point, long long point_len, const char *scalar, long long scalar_len,
	const char *msg, long long msg_len, const char *sig, long long sig_len, long long *out_len) {
	*out_len = 0;
	char *out = NULL;
	if (op == 2) {
		out = malloc(1);
		out[0] = '1';
		*out_len = 1;
		return out;
	}
	if (point_len != 65) return NULL;
	const void *key = NULL;
	if (op == 0) {
		if (scalar_len != 32) return NULL;
		char x963[97];
		memcpy(x963, point, 65);
		memcpy(x963 + 65, scalar, 32);
		key = nomen_ec_key(x963, 97, 1);
		memset(x963, 0, sizeof(x963));
	} else {
		key = nomen_ec_key(point, 65, 0);
	}
	if (!key) return NULL;
	const void *data = nomen_ec_CFDataCreate(NULL, (const unsigned char *)msg, msg_len);
	const void *alg = nomen_ec_kSecKeyAlgorithmECDSASignatureMessageX962SHA256;
	if (op == 0) {
		const void *der = nomen_ec_SecKeyCreateSignature(key, alg, data, NULL);
		if (der) {
			long long n = nomen_ec_CFDataGetLength(der);
			out = malloc((size_t)n + 1);
			memcpy(out, nomen_ec_CFDataGetBytePtr(der), (size_t)n);
			*out_len = n;
			nomen_ec_CFRelease(der);
		}
	} else {
		const void *s = nomen_ec_CFDataCreate(NULL, (const unsigned char *)sig, sig_len);
		if (nomen_ec_SecKeyVerifySignature(key, alg, data, s, NULL)) {
			out = malloc(1);
			out[0] = '1';
			*out_len = 1;
		}
		nomen_ec_CFRelease(s);
	}
	nomen_ec_CFRelease(data);
	nomen_ec_CFRelease(key);
	return out;
}
#else
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

// OpenSSL 1.1.1+/3.x libcrypto, loaded at run time.
static struct {
	int loaded; // 0 untried, 1 ok, -1 unavailable
	void *(*d2i_AutoPrivateKey)(void **, const unsigned char **, long long);
	void *(*d2i_PUBKEY)(void **, const unsigned char **, long long);
	void (*EVP_PKEY_free)(void *);
	void *(*EVP_MD_CTX_new)(void);
	void (*EVP_MD_CTX_free)(void *);
	const void *(*EVP_sha256)(void);
	int (*EVP_DigestSignInit)(void *, void **, const void *, void *, void *);
	int (*EVP_DigestSign)(void *, unsigned char *, size_t *, const unsigned char *, size_t);
	int (*EVP_DigestVerifyInit)(void *, void **, const void *, void *, void *);
	int (*EVP_DigestVerify)(void *, const unsigned char *, size_t, const unsigned char *, size_t);
} nomen_ec_ossl;

static int nomen_ec_ossl_load(void) {
	if (nomen_ec_ossl.loaded) return nomen_ec_ossl.loaded > 0;
	const char *names[] = { getenv("NOMEN_LIBCRYPTO"), "libcrypto.so.3", "libcrypto.so.1.1", "libcrypto.so" };
	void *lib = NULL;
	for (unsigned i = 0; i < sizeof(names) / sizeof(names[0]) && !lib; i++) {
		if (names[i]) lib = dlopen(names[i], RTLD_NOW);
	}
	nomen_ec_ossl.loaded = -1;
	if (!lib) return 0;
	#define NOMEN_EC_SYM(name) if (!(*(void **)&nomen_ec_ossl.name = dlsym(lib, #name))) return 0;
	NOMEN_EC_SYM(d2i_AutoPrivateKey)
	NOMEN_EC_SYM(d2i_PUBKEY)
	NOMEN_EC_SYM(EVP_PKEY_free)
	NOMEN_EC_SYM(EVP_MD_CTX_new)
	NOMEN_EC_SYM(EVP_MD_CTX_free)
	NOMEN_EC_SYM(EVP_sha256)
	NOMEN_EC_SYM(EVP_DigestSignInit)
	NOMEN_EC_SYM(EVP_DigestSign)
	NOMEN_EC_SYM(EVP_DigestVerifyInit)
	NOMEN_EC_SYM(EVP_DigestVerify)
	#undef NOMEN_EC_SYM
	nomen_ec_ossl.loaded = 1;
	return 1;
}

static char *nomen_ec_p256(int op, const char *point, long long point_len, const char *scalar, long long scalar_len,
	const char *msg, long long msg_len, const char *sig, long long sig_len, long long *out_len) {
	*out_len = 0;
	char *out = NULL;
	if (!nomen_ec_ossl_load()) return NULL;
	if (op == 2) {
		out = malloc(1);
		out[0] = '1';
		*out_len = 1;
		return out;
	}
	if (point_len != 65) return NULL;
	// The key as canonical DER: an ECPrivateKey (SEC1) with
	// the curve and point, or a SubjectPublicKeyInfo.
	static const unsigned char curve[] = { 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07 };
	unsigned char der[121];
	long long der_len = 0;
	void *pkey = NULL;
	const unsigned char *p = der;
	if (op == 0) {
		if (scalar_len != 32) return NULL;
		static const unsigned char head[] = { 0x30, 0x77, 0x02, 0x01, 0x01, 0x04, 0x20 };
		memcpy(der, head, 7);
		memcpy(der + 7, scalar, 32);
		der[39] = 0xa0;
		der[40] = 0x0a;
		memcpy(der + 41, curve, 10);
		der[51] = 0xa1;
		der[52] = 0x44;
		der[53] = 0x03;
		der[54] = 0x42;
		der[55] = 0x00;
		memcpy(der + 56, point, 65);
		der_len = 121;
		pkey = nomen_ec_ossl.d2i_AutoPrivateKey(NULL, &p, der_len);
		memset(der, 0, sizeof(der));
	} else {
		static const unsigned char head[] = { 0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01 };
		memcpy(der, head, 13);
		memcpy(der + 13, curve, 10);
		der[23] = 0x03;
		der[24] = 0x42;
		der[25] = 0x00;
		memcpy(der + 26, point, 65);
		der_len = 91;
		pkey = nomen_ec_ossl.d2i_PUBKEY(NULL, &p, der_len);
	}
	if (!pkey) return NULL;
	void *ctx = nomen_ec_ossl.EVP_MD_CTX_new();
	if (ctx && op == 0 && nomen_ec_ossl.EVP_DigestSignInit(ctx, NULL, nomen_ec_ossl.EVP_sha256(), NULL, pkey) == 1) {
		size_t n = 0;
		if (nomen_ec_ossl.EVP_DigestSign(ctx, NULL, &n, (const unsigned char *)msg, (size_t)msg_len) == 1) {
			out = malloc(n + 1);
			if (nomen_ec_ossl.EVP_DigestSign(ctx, (unsigned char *)out, &n, (const unsigned char *)msg, (size_t)msg_len) == 1) {
				*out_len = (long long)n;
			} else {
				free(out);
				out = NULL;
			}
		}
	}
	if (ctx && op == 1 && nomen_ec_ossl.EVP_DigestVerifyInit(ctx, NULL, nomen_ec_ossl.EVP_sha256(), NULL, pkey) == 1) {
		if (nomen_ec_ossl.EVP_DigestVerify(ctx, (const unsigned char *)sig, (size_t)sig_len,
				(const unsigned char *)msg, (size_t)msg_len) == 1) {
			out = malloc(1);
			out[0] = '1';
			*out_len = 1;
		}
	}
	if (ctx) nomen_ec_ossl.EVP_MD_CTX_free(ctx);
	nomen_ec_ossl.EVP_PKEY_free(pkey);
	return out;
}
#endif

static nomen_string fast_c_CryptoOs_p256_(long long op, char *key_ptr, long long key_len, char *message_ptr, long long message_len, char *signature_ptr, long long signature_len) {
	nomen_string key = { key_ptr, key_len };
	nomen_string message = { message_ptr, message_len };
	nomen_string signature = { signature_ptr, signature_len };
	long long n = 0;
	long long point_len = key.len < 65 ? key.len : 65;
	char *buf = nomen_ec_p256((int)op, key.ptr, point_len, key.ptr + point_len, key.len - point_len,
		message.ptr, message.len, signature.ptr, signature.len, &n);
	if (!buf) {
		buf = malloc(1);
		n = 0;
	}
	return (nomen_string){ buf, n };
}
void fast_c_CryptoOs_p256(long long op, char *key_ptr, long long key_len, char *message_ptr, long long message_len, char *signature_ptr, long long signature_len, nomen_string *to) { *to = fast_c_CryptoOs_p256_(op, key_ptr, key_len, message_ptr, message_len, signature_ptr, signature_len); }

#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>
#include <unistd.h>

static struct termios nomen_pw_saved;
static volatile sig_atomic_t nomen_pw_hidden;

// A signal while echo is off: put the terminal back, then
// let the signal do what it would have done.
static void nomen_pw_signal(int sig) {
	if (nomen_pw_hidden) tcsetattr(0, TCSANOW, &nomen_pw_saved);
	signal(sig, SIG_DFL);
	raise(sig);
}

static char *nomen_read_hidden_line(const char *prompt, long long prompt_len, long long *out_len) {
	fwrite(prompt, 1, (size_t)prompt_len, stdout);
	fflush(stdout);
	static const int sigs[] = { SIGINT, SIGTERM, SIGQUIT, SIGHUP };
	struct sigaction old[4];
	int hidden = 0;
	if (isatty(0) && tcgetattr(0, &nomen_pw_saved) == 0) {
		struct sigaction sa;
		memset(&sa, 0, sizeof(sa));
		sa.sa_handler = nomen_pw_signal;
		sigemptyset(&sa.sa_mask);
		for (int i = 0; i < 4; i++) sigaction(sigs[i], &sa, &old[i]);
		struct termios quiet = nomen_pw_saved;
		quiet.c_lflag &= ~(tcflag_t)ECHO;
		nomen_pw_hidden = 1;
		if (tcsetattr(0, TCSAFLUSH, &quiet) == 0) {
			hidden = 1;
		} else {
			nomen_pw_hidden = 0;
			for (int i = 0; i < 4; i++) sigaction(sigs[i], &old[i], NULL);
		}
	}
	long long cap = 64;
	long long len = 1;
	char *buf = malloc((size_t)cap);
	buf[0] = '1';
	int c = getchar();
	int got_any = c != EOF;
	while (c != EOF && c != '\n') {
		if (len + 2 > cap) {
			cap *= 2;
			buf = realloc(buf, (size_t)cap);
		}
		buf[len++] = (char)c;
		c = getchar();
	}
	if (hidden) {
		tcsetattr(0, TCSAFLUSH, &nomen_pw_saved);
		nomen_pw_hidden = 0;
		for (int i = 0; i < 4; i++) sigaction(sigs[i], &old[i], NULL);
		// The typed newline wasn't echoed either.
		fputc('\n', stdout);
		fflush(stdout);
	}
	if (!got_any) len = 0;
	buf[len] = 0;
	*out_len = len;
	return buf;
}

static nomen_string fast_c_ConsoleOs_read_hidden_line_(char *prompt_ptr, long long prompt_len) {
	nomen_string prompt = { prompt_ptr, prompt_len };
	long long n = 0;
	char *buf = nomen_read_hidden_line(prompt.ptr, prompt.len, &n);
	return (nomen_string){ buf, n };
}
void fast_c_ConsoleOs_read_hidden_line(char *prompt_ptr, long long prompt_len, nomen_string *to) { *to = fast_c_ConsoleOs_read_hidden_line_(prompt_ptr, prompt_len); }

