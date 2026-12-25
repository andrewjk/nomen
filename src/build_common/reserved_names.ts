import { is_libc_function, libc_function_names } from "../build_c/utils/libc_header.ts";

/**
 * Names the native backends can't give a program's own declarations: C
 * keywords and macros, the C library's symbols and types, and the runtime's.
 * On C such a declaration doesn't compile; on aarch64 a function's label
 * replaces the C function in the whole program (`func puts` silenced
 * `Console.write_line`).
 */

const words = (text: string): string[] => text.trim().split(/\s+/);

/** C11 and C23 keywords. */
const C_KEYWORDS = new Set(
	words(`
	_Alignas _Alignof _Atomic _Bool _Complex _Generic _Imaginary _Noreturn _Static_assert
	_Thread_local alignas alignof asm auto bool break case char const constexpr continue default do
	double else enum extern false float for goto if inline int long nullptr register restrict return
	short signed sizeof static static_assert struct switch thread_local true typedef typeof
	typeof_unqual union unsigned void volatile while
	`),
);

/** Objective-C's built-in names (a GUI build compiles as Objective-C). They are
 *  fine as fields and members. */
const OBJC_NAMES = new Set(words("BOOL IMP NO Nil SEL YES autoreleasepool id nil super"));

/** Object-like macros of the headers the generated C and System's raw bodies
 *  include (macOS SDK, plus glibc's extra errno and signal names). */
const C_MACROS = new Set(
	words(`
	ACCESSPERMS ACCESSX_MAX_DESCRIPTORS ACCESSX_MAX_TABLESIZE AF_DECnet ALLPERMS ALTWERASE ARG_MAX
	ATTRIBUTION_NAME_MAX AUTH_OPEN_NOAUTHFD B0 B110 B115200 B1200 B134 B14400 B150 B1800 B19200
	B200 B230400 B2400 B28800 B300 B38400 B4800 B50 B57600 B600 B7200 B75 B76800 B9600 BADSIG
	BIG_ENDIAN BRKINT BS0 BS1 BSDLY BUFSIZ BYTE_ORDER CBRK CCAR_OFLOW CCTS_OFLOW CDISCARD
	CDSR_OFLOW CDSUSP CDTR_IFLOW CEOF CEOL CEOT CERASE CFLUSH CHARCLASS_NAME_MAX CHILD_MAX CIGNORE
	CINTR CKILL CLK_TCK CLNEXT CLOCAL CLOCKS_PER_SEC CMIN COLL_WEIGHTS_MAX CPUMON_MAKE_FATAL CQUIT
	CR0 CR1 CR2 CR3 CRDLY CREAD CREPRINT CRPRNT CRTSCTS CRTS_IFLOW CS5 CS6 CS7 CS8 CSIZE CSTART
	CSTATUS CSTOP CSTOPB CSUSP CTIME CWERASE DEFFILEMODE DIRBLKSIZ DOMAIN E2BIG EACCES EADDRINUSE
	EADDRNOTAVAIL EAFNOSUPPORT EAGAIN EALREADY EAUTH EBADARCH EBADE EBADEXEC EBADF EBADFD
	EBADMACHO EBADMSG EBADR EBADRPC EBADRQC EBADSLT EBUSY ECANCELED ECHILD ECHO ECHOCTL ECHOE
	ECHOK ECHOKE ECHONL ECHOPRT ECHRNG ECOMM ECONNABORTED ECONNREFUSED ECONNRESET EDEADLK
	EDEADLOCK EDESTADDRREQ EDEVERR EDOM EDQUOT EEXIST EFAULT EFBIG EFTYPE EHOSTDOWN EHOSTUNREACH
	EHWPOISON EIDRM EILSEQ EINPROGRESS EINTR EINVAL EIO EISCONN EISDIR EISNAM EKEYEXPIRED
	EKEYREJECTED EKEYREVOKED EL2HLT EL2NSYNC EL3HLT EL3RST ELAST ELIBACC ELIBBAD ELIBEXEC ELIBMAX
	ELIBSCN ELNRNG ELOOP EMEDIUMTYPE EMFILE EMLINK EMSGSIZE EMULTIHOP ENAMETOOLONG ENAVAIL
	ENEEDAUTH ENETDOWN ENETRESET ENETUNREACH ENFILE ENOANO ENOATTR ENOBUFS ENOCSI ENODATA ENODEV
	ENOENT ENOEXEC ENOKEY ENOLCK ENOLINK ENOMEDIUM ENOMEM ENOMSG ENONET ENOPKG ENOPOLICY
	ENOPROTOOPT ENOSPC ENOSR ENOSTR ENOSYS ENOTBLK ENOTCAPABLE ENOTCONN ENOTDIR ENOTEMPTY ENOTNAM
	ENOTRECOVERABLE ENOTSOCK ENOTSUP ENOTTY ENOTUNIQ ENXIO EOF EOPNOTSUPP EOVERFLOW EOWNERDEAD
	EPERM EPFNOSUPPORT EPIPE EPROCLIM EPROCUNAVAIL EPROGMISMATCH EPROGUNAVAIL EPROTO
	EPROTONOSUPPORT EPROTOTYPE EPWROFF EQFULL EQUIV_CLASS_MAX ERANGE EREMCHG EREMOTE EREMOTEIO
	ERESTART ERFKILL EROFS ERPCMISMATCH ESHLIBVERS ESHUTDOWN ESOCKTNOSUPPORT ESPIPE ESRCH ESTALE
	ESTRPIPE ETIME ETIMEDOUT ETOOMANYREFS ETXTBSY EUCLEAN EUNATCH EUSERS EWOULDBLOCK EXDEV EXFULL
	EXIT_FAILURE EXIT_SUCCESS EXPR_NEST_MAX EXTA EXTB EXTPROC FAPPEND FASYNC
	FCNTL_FS_SPECIFIC_BASE FF0 FF1 FFDLY FFDSYNC FFSYNC FILENAME_MAX FIOASYNC FIOCLEX FIODTYPE
	FIOGETOWN FIONBIO FIONCLEX FIONREAD FIOSETOWN FLUSHO FNDELAY FNONBLOCK
	FOOTPRINT_INTERVAL_RESET FOPEN_MAX FREAD FWRITE GETSIGSINFO_PLATFORM_BINARY GID_MAX HUGE HUPCL
	ICANON ICRNL IEXTEN IFNAMSIZ IFQ_MAXLEN IFSTATMAX IGNBRK IGNCR IGNPAR IMAXBEL INFINITY INLCR
	INPCK INT16_MAX INT16_MIN INT32_MAX INT32_MIN INT64_MAX INT64_MIN INT8_MAX INT8_MIN INTMAX_MAX
	INTMAX_MIN INTPTR_MAX INTPTR_MIN IOCPARM_MASK IOCPARM_MAX IOV_MAX ISIG ISTRIP IUTF8 IXANY
	IXOFF IXON LINE_MAX LINK_MAX LITTLE_ENDIAN LLONG_MAX LLONG_MIN L_ctermid L_tmpnam
	MATH_ERREXCEPT MATH_ERRNO MAXFLOAT MAXNAMLEN MAX_CANON MAX_INPUT MB_CUR_MAX MB_LEN_MAX
	MCL_CURRENT MCL_FUTURE MDMBUF MINSIGSTKSZ NAME_MAX NAN NBBY NCCS NFDBITS NGROUPS_MAX NL0 NL1
	NL2 NL3 NLDLY NOFLSH NOKERNINFO NSIG NULL NZERO OCRNL OFDEL OFF_MAX OFF_MIN OFILL ONLCR ONLRET
	ONOCR ONOEOT OPEN_MAX OPOST OVERFLOW OXTABS PARENB PARMRK PARODD PASS_MAX PATH_MAX PDP_ENDIAN
	PENDIN PF_DECnet PIPE_BUF PLOSS POLLATTRIB POLLERR POLLEXTEND POLLHUP POLLIN POLLNLINK
	POLLNVAL POLLOUT POLLPRI POLLRDBAND POLLRDNORM POLLSTANDARD POLLWRBAND POLLWRITE POLLWRNORM
	PPPDISC PTRDIFF_MAX PTRDIFF_MIN P_tmpdir QUAD_MAX QUAD_MIN RAND_MAX READ_ADVISE_RANGES_MAX
	RE_DUP_MAX RSIZE_MAX RU_PROC_RUNS_RESLIDE R_OK SCHAR_MAX SCHAR_MIN SHRT_MAX SHRT_MIN SIGABRT
	SIGALRM SIGBUS SIGCHLD SIGCONT SIGEMT SIGFPE SIGHUP SIGILL SIGINFO SIGINT SIGIO SIGIOT SIGKILL
	SIGPIPE SIGPOLL SIGPROF SIGPWR SIGQUIT SIGRTMAX SIGRTMIN SIGSEGV SIGSTKFLT SIGSTKSZ SIGSTOP
	SIGSYS SIGTERM SIGTRAP SIGTSTP SIGTTIN SIGTTOU SIGURG SIGUSR1 SIGUSR2 SIGVTALRM SIGWINCH
	SIGXCPU SIGXFSZ SING SIZE_MAX SIZE_T_MAX SLIPDISC SOMAXCONN SONPX_SETOPTSHUT SSIZE_MAX
	SS_DISABLE SS_ONSTACK STDC_HEADERS STDERR_FILENO STDIN_FILENO STDOUT_FILENO
	SYNC_VOLUME_FULLSYNC SYNC_VOLUME_WAIT TAB0 TAB1 TAB2 TAB3 TABDLY TABLDISC TCIFLUSH TCIOFF
	TCIOFLUSH TCION TCOFLUSH TCOOFF TCOON TCSADRAIN TCSAFLUSH TCSANOW TCSASOFT TEMP_FAILURE_RETRY
	TIME_UTC TLOSS TMP_MAX TOSTOP TRACEBUF TRAP_BRKPT TRAP_TRACE TTYDISC UCHAR_MAX UID_MAX
	UINT16_MAX UINT32_MAX UINT64_MAX UINT8_MAX UINTMAX_MAX UINTPTR_MAX ULLONG_MAX ULONG_LONG_MAX
	ULONG_MAX UNDERFLOW UQUAD_MAX USER_ADDR_NULL USER_FSIGNATURES_CDHASH_LEN USHRT_MAX UTIME_NOW
	UTIME_OMIT VDISCARD VDSUSP VEOF VEOL VEOL2 VERASE VINTR VKILL VLNEXT VMIN VQUIT VREPRINT
	VSTART VSTATUS VSTOP VSUSP VT0 VT1 VTDLY VTIME VWERASE WAIT_ANY WAIT_MYPGRP WCHAR_MAX
	WCHAR_MIN WCONTINUED WCOREFLAG WEXITED WINT_MAX WINT_MIN WNOHANG WNOWAIT WORD_BIT WSTOPPED
	WUNTRACED W_OK X_OK X_TLOSS d_fileno errno ifc_buf ifc_req ifr_addr ifr_broadaddr ifr_curcap
	ifr_data ifr_devmtu ifr_dstaddr ifr_flags ifr_intval ifr_kpi ifr_media ifr_metric ifr_mtu
	ifr_phys ifr_reqcap ifr_route_refcnt ifr_wake_flags linux math_errhandling pseudo_AF_HDRCMPLT
	pseudo_AF_KEY pseudo_AF_PIP pseudo_AF_RTIP pseudo_AF_XTP ru_first ru_last sa_handler
	sa_sigaction st_atime st_birthtime st_ctime st_mtime sv_onstack unix
	w_coredump w_retcode w_stopsig w_stopval w_termsig
	`),
);

/** The macros that come in families (`O_RDONLY`, `M_PI`, `SIG_DFL`). */
const C_MACRO_FAMILIES = new Set(
	words(`
	AF APPLE AT BC BUS CHAR CLD CLOCK CLONE CONNECT CPF DST DT DTF EF EPOLL EV EVFILT F FD FILESEC
	FP FPE HUGE IF IFCAP IFF IFRTYPE ILL IN INT IOC IOPOL IPPROTO ITIMER KEV KEVENT L LOCK LONG M
	MAC MADV MAP MINCORE MS MSG NET NETSVC NL NOTE NSIG O P PF POLL POSIX PRIO PROT PTHREAD QOS
	RENAME RLIM RLIMIT RUSAGE S SA SAE SCHED SCM SEEK SEGV SF SHUT SI SIG SIGEV SO SOCK SOL SV
	TARGET TCP TIOCM TIOCPKT TTYDEF UF UINT WAKEMON
	`),
);

/** Functions (and function-like macros) that libc_header.ts leaves out: a
 *  `foreign func` can't take their prototype from a header on every platform. */
const MORE_C_FUNCTIONS = new Set(
	words(`
	accept4 adjtime basename canonicalize_file_name cfmakeraw cfsetspeed clearenv
	clearerr_unlocked clock_gettime_nsec_np connectx copy_file_range dirname disconnectx eaccess
	epoll_create epoll_create1 epoll_ctl epoll_pwait epoll_wait euidaccess eventfd eventfd_read
	eventfd_write execvpe exp10 exp10f exp10l fallocate fdclosedir fdscandir fdscandir_b
	feof_unlocked ferror_unlocked fileno_unlocked filesec_dup filesec_free filesec_get_property
	filesec_init filesec_query_property filesec_set_property filesec_unset_property flock
	fpclassify fropen futimes fwopen gamma get_current_dir_name getauxval getcontext getcpu
	getdirentries getentropy getrandom gettid group_member howmany htonl htonll htons
	inotify_add_watch inotify_init inotify_rm_watch isfinite isgreater isgreaterequal isinf isless
	islessequal islessgreater isnan isnormal isunordered kevent kevent64 kqueue lutimes madvise
	major makecontext makedev memfd_create memfrob mempcpy mincore minherit minor mremap ntohl
	ntohll ntohs offsetof open_dprotected_np openat_authenticated_np openat_dprotected_np openx_np
	pfctlinput posix2time pow10 ppoll prctl pthread_attr_get_qos_class_np
	pthread_attr_set_qos_class_np pthread_cleanup_pop pthread_cleanup_push
	pthread_cond_signal_thread_np pthread_cond_timedwait_relative_np pthread_cpu_number_np
	pthread_create_suspended_np pthread_from_mach_thread_np pthread_get_qos_class_np
	pthread_get_stackaddr_np pthread_get_stacksize_np pthread_getname_np pthread_is_threaded_np
	pthread_jit_write_freeze_callbacks_np pthread_jit_write_protect_np
	pthread_jit_write_protect_supported_np pthread_jit_write_with_callback_np
	pthread_mach_thread_np pthread_main_np pthread_override_qos_class_end_np
	pthread_override_qos_class_start_np pthread_set_qos_class_self_np pthread_setname_np
	pthread_threadid_np pthread_yield_np qos_class_main qos_class_self rawmemchr renameat2
	scandirat scandirat_b secure_getenv sendfile setcontext settimeofday sigblock sigmask signalfd
	signbit sigsetmask sigvec sincos sincosf sincosl splice strfry strverscmp swapcontext
	sync_file_range syncfs tee tgkill time2posix timegm timelocal timeradd timerclear timercmp
	timerfd_create timerfd_gettime timerfd_settime timerisset timersub timevalcmp tzsetwall
	updwtmp versionsort vmsplice
	`),
);

const C_VARIABLES = new Set(
	words(`
	stderr stdin stdout daylight environ getdate_err optarg opterr optind optopt optreset program_invocation_name
	program_invocation_short_name signgam suboptarg sys_errlist sys_nerr sys_siglist sys_signame
	timezone tzname
	`),
);

/** Types and struct tags; the `_t` ones go by their suffix, which POSIX reserves. */
const C_TYPES = new Set(
	words(`
	DIR FILE accessx_descriptor addrinfo clockinfo cmsghdr dirent epoll_data epoll_event exception
	fattributiontag fchecklv fd_mask fd_set fgetsigsinfo file_handle flock flocktimeout fpunchhole
	fsignatures fspecread fssearchblock fstore fsupplement ftrimactivefile group hostent
	if_clonereq if_data if_data64 if_msghdr if_msghdr2 if_nameindex ifa_msghdr ifaliasreq ifconf
	ifdevmtu ifdrv ifkpi ifma_msghdr ifma_msghdr2 ifmediareq ifnet_interface_advisory ifqueue
	ifreq ifstat in_addr iovec itimerval kev_dl_proto_data kevent kevent64_s klist knote lconv
	linger log2phys mallinfo msghdr net_event_data ostat passwd pollfd
	proc_rlimit_control_wakeupmon pthread_override_s radvisory radvisoryv regmatch rlimit
	rslvmulti_req rusage rusage_info_current rusage_info_v0 rusage_info_v1 rusage_info_v2
	rusage_info_v3 rusage_info_v4 rusage_info_v5 rusage_info_v6 sa_endpoints sched_param
	searchstate sf_hdtr sigaction sigevent sigstack sigval sigvec so_np_extensions sockaddr
	sockaddr_in sockaddr_storage sockaddr_un sockproto stat termios timespec timeval timeval32
	timeval64 timezone tm ttysize u_char u_int u_long u_short ucontext uint ushort utsname va_list
	wait winsize
	`),
);

/** `pthread`, `clock`: a type of this name would give a method the name of a C
 *  function (`pthread_create`). */
let prefixes: Set<string> | undefined;
function c_function_prefixes(): Set<string> {
	if (prefixes) return prefixes;
	prefixes = new Set(["nomen"]);
	for (const name of [...libc_function_names(), ...MORE_C_FUNCTIONS]) {
		for (let at = name.indexOf("_"); at > 0; at = name.indexOf("_", at + 1)) {
			prefixes.add(name.slice(0, at));
		}
	}
	return prefixes;
}

/** Whether C reads `name` as something other than an identifier, wherever it
 *  is written: such a name can't even be a local or a field. (`stdin` can: its
 *  macro only gives the variable another name.) */
export function is_c_word(name: string): boolean {
	return C_KEYWORDS.has(name) || C_MACROS.has(name) || is_family_macro(name);
}

function is_family_macro(name: string): boolean {
	return /^[A-Z]+_[A-Z0-9_]+$/.test(name) && C_MACRO_FAMILIES.has(name.slice(0, name.indexOf("_")));
}

/** Whether a file-scope symbol called `name` would clash with C or the runtime. */
export function is_reserved_symbol(name: string): boolean {
	if (is_c_word(name) || OBJC_NAMES.has(name)) return true;
	// Mach-O puts a `_` before C's names, so the label `_puts` is C's `puts`.
	const bare = name.replace(/^_+/, "");
	return (
		is_libc_function(bare) ||
		MORE_C_FUNCTIONS.has(bare) ||
		C_VARIABLES.has(bare) ||
		C_TYPES.has(bare) ||
		/^[a-z0-9_]+_t$/.test(bare) ||
		// The runtime's names, and the escaped names below.
		/^(?:nomen_|nm[gtu]_)/.test(bare)
	);
}

/** Whether a user type called `name` needs another name in the build. Its
 *  `members` are the names joined to it (`F_OK` for `enum F { OK }`). */
export function is_reserved_type(name: string, members: string[] = []): boolean {
	return (
		is_reserved_symbol(name) ||
		c_function_prefixes().has(name) ||
		members.some((member) => is_c_word(`${name}_${member}`))
	);
}

/** What the checker puts before a reserved type's name. */
export const RESERVED_TYPE_PREFIX = "nmt_";

/** The native symbol of a free function whose source-level label is `label`. */
export function escape_function_label(label: string): string {
	return is_reserved_symbol(label) ? `nmu_${label}` : label;
}
