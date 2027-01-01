Fixtures for `test/http_server.test.ts`.

The certificates are self-signed test certificates for `localhost` and
`127.0.0.1`, valid for 100 years, with keys that protect nothing:

```bash
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout ec_key.pem -out ec_cert.pem -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout rsa_key.pem -out rsa_cert.pem -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

`ec_key.pem` is PKCS#8 (`BEGIN PRIVATE KEY`), the form certbot writes.
