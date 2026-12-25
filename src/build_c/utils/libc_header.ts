/**
 * The functions of the C library, by the header that declares them. Listed from
 * the macOS SDK: all of the headers every generated file includes, and what
 * POSIX (2008, with XSI) shows of the others.
 */
const LIBC_FUNCTIONS: Record<string, string> = {
	"arpa/inet.h": `
		inet_addr inet_ntoa inet_ntop inet_pton`,
	"ctype.h": `
		isalnum isalpha isascii isblank iscntrl isdigit isgraph islower isprint ispunct isspace
		isupper isxdigit toascii tolower toupper`,
	"dirent.h": `
		alphasort closedir dirfd fdopendir opendir readdir readdir_r rewinddir scandir scandir_b
		seekdir telldir`,
	"dlfcn.h": `
		dlclose dlerror dlopen dlsym`,
	"fcntl.h": `
		creat fcntl open openat`,
	"grp.h": `
		endgrent getgrent getgrgid getgrgid_r getgrnam getgrnam_r setgrent`,
	"locale.h": `
		duplocale freelocale localeconv newlocale setlocale uselocale`,
	"math.h": `
		acos acosf acosh acoshf acoshl acosl asin asinf asinh asinhf asinhl asinl atan atan2
		atan2f atan2l atanf atanh atanhf atanhl atanl cbrt cbrtf cbrtl ceil ceilf ceill copysign
		copysignf copysignl cos cosf cosh coshf coshl cosl erf erfc erfcf erfcl erff erfl exp exp2
		exp2f exp2l expf expl expm1 expm1f expm1l fabs fabsf fabsl fdim fdimf fdiml floor floorf
		floorl fma fmaf fmal fmax fmaxf fmaxl fmin fminf fminl fmod fmodf fmodl frexp frexpf
		frexpl hypot hypotf hypotl ilogb ilogbf ilogbl j0 j1 jn ldexp ldexpf ldexpl lgamma lgammaf
		lgammal llrint llrintf llrintl llround llroundf llroundl log log10 log10f log10l log1p
		log1pf log1pl log2 log2f log2l logb logbf logbl logf logl lrint lrintf lrintl lround
		lroundf lroundl modf modff modfl nan nanf nanl nearbyint nearbyintf nearbyintl nextafter
		nextafterf nextafterl nexttoward nexttowardf nexttowardl pow powf powl remainder
		remainderf remainderl remquo remquof remquol rint rintf rintl round roundf roundl scalb
		scalbln scalblnf scalblnl scalbn scalbnf scalbnl sin sinf sinh sinhf sinhl sinl sqrt sqrtf
		sqrtl tan tanf tanh tanhf tanhl tanl tgamma tgammaf tgammal trunc truncf truncl y0 y1 yn`,
	"net/if.h": `
		if_freenameindex if_indextoname if_nameindex if_nametoindex`,
	"netdb.h": `
		endhostent endnetent endprotoent endservent freeaddrinfo gai_strerror getaddrinfo
		gethostbyaddr gethostbyname gethostent getnameinfo getnetbyaddr getnetbyname getnetent
		getprotobyname getprotobynumber getprotoent getservbyname getservbyport getservent
		sethostent setnetent setprotoent setservent`,
	"poll.h": `
		poll`,
	"pthread.h": `
		pthread_atfork pthread_attr_destroy pthread_attr_getdetachstate pthread_attr_getguardsize
		pthread_attr_getinheritsched pthread_attr_getschedparam pthread_attr_getschedpolicy
		pthread_attr_getscope pthread_attr_getstack pthread_attr_getstackaddr
		pthread_attr_getstacksize pthread_attr_init pthread_attr_setdetachstate
		pthread_attr_setguardsize pthread_attr_setinheritsched pthread_attr_setschedparam
		pthread_attr_setschedpolicy pthread_attr_setscope pthread_attr_setstack
		pthread_attr_setstackaddr pthread_attr_setstacksize pthread_cancel pthread_cond_broadcast
		pthread_cond_destroy pthread_cond_init pthread_cond_signal pthread_cond_timedwait
		pthread_cond_wait pthread_condattr_destroy pthread_condattr_getpshared
		pthread_condattr_init pthread_condattr_setpshared pthread_create pthread_detach
		pthread_equal pthread_exit pthread_getconcurrency pthread_getschedparam
		pthread_getspecific pthread_join pthread_key_create pthread_key_delete
		pthread_mutex_destroy pthread_mutex_getprioceiling pthread_mutex_init pthread_mutex_lock
		pthread_mutex_setprioceiling pthread_mutex_trylock pthread_mutex_unlock
		pthread_mutexattr_destroy pthread_mutexattr_getpolicy_np pthread_mutexattr_getprioceiling
		pthread_mutexattr_getprotocol pthread_mutexattr_getpshared pthread_mutexattr_gettype
		pthread_mutexattr_init pthread_mutexattr_setpolicy_np pthread_mutexattr_setprioceiling
		pthread_mutexattr_setprotocol pthread_mutexattr_setpshared pthread_mutexattr_settype
		pthread_once pthread_rwlock_destroy pthread_rwlock_init pthread_rwlock_rdlock
		pthread_rwlock_tryrdlock pthread_rwlock_trywrlock pthread_rwlock_unlock
		pthread_rwlock_wrlock pthread_rwlockattr_destroy pthread_rwlockattr_getpshared
		pthread_rwlockattr_init pthread_rwlockattr_setpshared pthread_self pthread_setcancelstate
		pthread_setcanceltype pthread_setconcurrency pthread_setschedparam pthread_setspecific
		pthread_testcancel`,
	"pwd.h": `
		endpwent getpwent getpwnam getpwnam_r getpwuid getpwuid_r setpwent`,
	"sched.h": `
		sched_get_priority_max sched_get_priority_min sched_yield`,
	"semaphore.h": `
		sem_close sem_destroy sem_getvalue sem_init sem_open sem_post sem_trywait sem_unlink
		sem_wait`,
	"signal.h": `
		bsd_signal kill killpg psignal pthread_kill pthread_sigmask raise sigaction sigaddset
		sigaltstack sigdelset sigemptyset sigfillset sighold sigignore siginterrupt sigismember
		signal sigpause sigpending sigprocmask sigrelse sigset sigsuspend sigwait`,
	"spawn.h": `
		posix_spawn posix_spawn_file_actions_addchdir posix_spawn_file_actions_addclose
		posix_spawn_file_actions_adddup2 posix_spawn_file_actions_addfchdir
		posix_spawn_file_actions_addopen posix_spawn_file_actions_destroy
		posix_spawn_file_actions_init posix_spawnattr_destroy posix_spawnattr_getflags
		posix_spawnattr_getpgroup posix_spawnattr_getsigdefault posix_spawnattr_getsigmask
		posix_spawnattr_init posix_spawnattr_setflags posix_spawnattr_setpgroup
		posix_spawnattr_setsigdefault posix_spawnattr_setsigmask posix_spawnp`,
	"stdio.h": `
		asprintf clearerr ctermid ctermid_r dprintf fclose fdopen feof ferror fflush fgetc fgetln
		fgetpos fgets fileno flockfile fmemopen fmtcheck fopen fprintf fpurge fputc fputs fread
		freopen fscanf fseek fseeko fsetpos ftell ftello ftrylockfile funlockfile funopen fwrite
		getc getc_unlocked getchar getchar_unlocked getdelim getline gets getw open_memstream
		pclose perror popen printf putc putc_unlocked putchar putchar_unlocked puts putw remove
		rename renameat renameatx_np renamex_np rewind scanf setbuf setbuffer setlinebuf setvbuf
		snprintf sprintf sscanf tempnam tmpfile tmpnam ungetc vasprintf vdprintf vfprintf vfscanf
		vprintf vscanf vsnprintf vsprintf vsscanf`,
	"stdlib.h": `
		a64l abort abs aligned_alloc alloca arc4random arc4random_addrandom arc4random_buf
		arc4random_stir arc4random_uniform at_quick_exit atexit atexit_b atof atoi atol atoll
		bsearch bsearch_b calloc cgetcap cgetclose cgetent cgetfirst cgetmatch cgetnext cgetnum
		cgetset cgetstr cgetustr daemon devname devname_r div drand48 ecvt erand48 exit fcvt free
		gcvt getbsize getenv getiopolicy_np getloadavg getprogname getsubopt grantpt heapsort
		heapsort_b initstate jrand48 l64a labs lcong48 ldiv llabs lldiv lrand48 malloc
		malloc_type_aligned_alloc malloc_type_calloc malloc_type_free malloc_type_malloc
		malloc_type_posix_memalign malloc_type_realloc malloc_type_valloc malloc_type_zone_calloc
		malloc_type_zone_free malloc_type_zone_malloc malloc_type_zone_memalign
		malloc_type_zone_realloc malloc_type_zone_valloc mblen mbstowcs mbtowc mergesort
		mergesort_b mkstemp mktemp mrand48 nrand48 posix_memalign posix_openpt psort psort_b
		psort_r ptsname ptsname_r putenv qsort qsort_b qsort_r quick_exit radixsort rand rand_r
		random realloc reallocf realpath rpmatch seed48 setenv setiopolicy_np setkey setprogname
		setstate sradixsort srand srand48 sranddev srandom srandomdev strtod strtof strtol strtold
		strtoll strtonum strtoq strtoul strtoull strtouq system unlockpt unsetenv valloc wait3
		wait4 wcstombs wctomb`,
	"string.h": `
		bcmp bcopy bzero ffsl ffsll fls flsl flsll index memccpy memchr memcmp memcpy memmem
		memmove memset memset_pattern16 memset_pattern4 memset_pattern8 memset_s rindex stpcpy
		stpncpy strcasestr strcat strchr strchrnul strcmp strcoll strcpy strcspn strdup strerror
		strerror_r strlcat strlcpy strlen strmode strncat strncmp strncpy strndup strnlen strnstr
		strpbrk strrchr strsep strsignal strsignal_r strspn strstr strtok strtok_r strxfrm swab
		timingsafe_bcmp`,
	"strings.h": `
		ffs strcasecmp strncasecmp`,
	"sys/ioctl.h": `
		ioctl`,
	"sys/mman.h": `
		mlock mlockall mmap mprotect msync munlock munlockall munmap posix_madvise shm_open
		shm_unlink`,
	"sys/resource.h": `
		getpriority getrlimit getrusage setpriority setrlimit`,
	"sys/select.h": `
		pselect select`,
	"sys/socket.h": `
		accept bind connect getpeername getsockname getsockopt listen recv recvfrom recvmsg send
		sendmsg sendto setsockopt shutdown sockatmark socket socketpair`,
	"sys/stat.h": `
		chflags chmod chmodx_np fchflags fchflagsat fchmod fchmodat fchmodx_np fstat fstatat
		fstatx_np futimens getumask lchflags lchmod lstat lstatx_np mkdir mkdirat mkdirx_np mkfifo
		mkfifoat mkfifox_np mknod mknodat stat statx_np umask umaskx_np utimensat`,
	"sys/statvfs.h": `
		fstatvfs statvfs`,
	"sys/time.h": `
		getitimer gettimeofday setitimer utimes`,
	"sys/uio.h": `
		readv writev`,
	"sys/utsname.h": `
		uname`,
	"sys/wait.h": `
		wait waitid waitpid`,
	"syslog.h": `
		closelog openlog setlogmask syslog`,
	"termios.h": `
		cfgetispeed cfgetospeed cfsetispeed cfsetospeed tcdrain tcflow tcflush tcgetattr tcgetsid
		tcsendbreak tcsetattr`,
	"time.h": `
		asctime asctime_r clock clock_getres clock_gettime clock_settime ctime ctime_r difftime
		getdate gmtime gmtime_r localtime localtime_r mktime nanosleep strftime strptime time
		timespec_get tzset`,
	"unistd.h": `
		access accessx_np acct add_profil alarm brk chdir chown chroot close confstr crypt dup
		dup2 dup3 encrypt endusershell exchangedata execl execle execlp execv execvP execve execvp
		faccessat fchdir fchown fchownat fflagstostr ffsctl fgetattrlist fork fpathconf freadlink
		fsctl fsetattrlist fsync fsync_volume_np ftruncate getattrlist getattrlistat
		getattrlistbulk getcwd getdirentriesattr getdomainname getdtablesize getegid geteuid
		getgid getgrouplist getgroups gethostid gethostname gethostuuid getlogin getlogin_r
		getmode getopt getpagesize getpass getpeereid getpgid getpgrp getpid getppid getsgroups_np
		getsid getuid getusershell getwd getwgroups_np initgroups iruserok iruserok_sa isatty
		issetugid lchown link linkat lockf lseek mkdtemp mkdtempat_np mkostemp mkostemps
		mkostempsat_np mkpath_np mkpathat_np mkstemp_dprotected_np mkstemps mkstempsat_np nfssvc
		nice pathconf pause pipe pipe2 pread profil pthread_getugid_np pthread_setugid_np pwrite
		rcmd rcmd_af read readlink readlinkat reboot revoke rmdir rresvport rresvport_af ruserok
		sbrk searchfs setattrlist setattrlistat setdomainname setegid seteuid setgid setgroups
		sethostid sethostname setlogin setmode setpgid setpgrp setregid setreuid setrgid setruid
		setsgroups_np setsid setuid setusershell setwgroups_np sleep strtofflags swapon symlink
		symlinkat sync sync_volume_np syscall sysconf tcgetpgrp tcsetpgrp truncate ttyname
		ttyname_r ttyslot ualarm undelete unlink unlinkat unwhiteout usleep vfork write`,
	"utime.h": `
		utime`,
	"wchar.h": `
		btowc fgetwc fgetws fputwc fputws fwide fwprintf fwscanf getwc getwchar iswalnum iswalpha
		iswcntrl iswctype iswdigit iswgraph iswlower iswprint iswpunct iswspace iswupper iswxdigit
		mbrlen mbrtowc mbsinit mbsnrtowcs mbsrtowcs open_wmemstream putwc putwchar swprintf
		swscanf towlower towupper ungetwc vfwprintf vfwscanf vswprintf vswscanf vwprintf vwscanf
		wcpcpy wcpncpy wcrtomb wcscasecmp wcscat wcschr wcscmp wcscoll wcscpy wcscspn wcsdup
		wcsftime wcslen wcsncasecmp wcsncat wcsncmp wcsncpy wcsnlen wcsnrtombs wcspbrk wcsrchr
		wcsrtombs wcsspn wcsstr wcstod wcstof wcstok wcstol wcstold wcstoll wcstoul wcstoull
		wcswidth wcsxfrm wctob wctype wcwidth wmemchr wmemcmp wmemcpy wmemmove wmemset wprintf
		wscanf`,
	"wctype.h": `
		iswascii iswblank iswhexnumber iswideogram iswnumber iswphonogram iswrune iswspecial
		towctrans wctrans`,
};

const HEADERS = new Map(
	Object.entries(LIBC_FUNCTIONS).flatMap(([header, names]) =>
		names
			.trim()
			.split(/\s+/)
			.map((name) => [name, header] as const),
	),
);

/** The standard header that declares the C function `name`, if one does. */
export default function libc_header(name: string): string | undefined {
	return HEADERS.get(name);
}

export function is_libc_function(name: string): boolean {
	return HEADERS.has(name);
}

export function libc_function_names(): Iterable<string> {
	return HEADERS.keys();
}
