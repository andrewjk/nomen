# clicmp.py: the port's CLI and the TS CLI, side by side: same output, exit code and files?
import subprocess,os,shutil,re,sys,filecmp
S=os.environ["NOMEN_WORK"]; W=os.getcwd()
port=os.environ.get("PORT",S+"/pall/compiler_o2"); ts=["node",S+"/dist/index.mjs"]
D=S+"/clicmp"
def setup(side):
    d=f"{D}/{side}/w"; shutil.rmtree(d,ignore_errors=True); os.makedirs(d)
    os.symlink(W+"/core",d+"/core")
    def w(n,t):
        os.makedirs(os.path.dirname(f"{d}/{n}"),exist_ok=True); open(f"{d}/{n}","w").write(t)
    w("ok/hello.nm",'import System\n\npub func main = (Init init) {\n\tConsole.write_line("hi \\{init.args.length}")\n\tfor arg of init.args {\n\t\tConsole.write_line(arg)\n\t}\n}\n')
    w("bad/bad.nm",'import System\n\npub func main = () {\n\tconst x = 1 + "a"\n\tConsole.write_line(missing)\n}\n')
    w("warn/warn.nm",'import System\n\npub func main = () {\n\tconst int x = 1\n\tConsole.write_line("a")\n}\n')
    w("code/code.nm",'import System\n\npub func main = () {\n\tConsole.write_line("bye")\n\tProcess.exit(3)\n}\n')
    w("fmt/a.nm",'import   System\nfunc  add=(int a,int b,out int)=>a+b\npub func main=() {\nconst int x = add(1,2)\n  Console.write_line("\\{x}")\n}\n')
    w("fmt/sub/b.nm",'import System\n\npub func main = () {\n\tConsole.write_line("fine")\n}\n')
    w("pkg/package.jsonc",'{\n\t// comment\n\t"name": "p",\n\t"entry": "src/main.nm",\n\t"imports": { "System": "../core" }\n}\n')
    w("pkg/src/main.nm",'import System\n\npub func main = () {\n\tConsole.write_line("\\{area(3)}")\n}\n')
    w("pkg/src/shapes.nm",'pub func area = (int r, out int) => r * r\n')
    w("text/note.txt","x")
    shutil.rmtree(f"{D}/{side}/bare",ignore_errors=True); w("../bare/x/a.nm","import System\n\npub func main = () { }\n")
    return d
cases=[(".","check --in ok/hello.nm"),(".","run --in ok/hello.nm -- one two"),(".","run --arch c --in ok/hello.nm"),(".","run --arch js --in ok/hello.nm"),
(".","build --release --in ok/hello.nm --out out/hello"),(".","build --arch c --audit --in ok/hello.nm"),(".","check --in bad/bad.nm"),(".","build --in bad/bad.nm"),(".","check --in warn/warn.nm"),
(".","run --in code/code.nm"),("pkg","run"),("pkg","check"),("ok","run"),("text","run"),(".","run --in none.nm"),(".","run --in text/note.txt"),(".","format --in fmt --check"),(".","format --in fmt"),(".","build --in ok"),(".",""),(".","frob"),(".","run --trace --in ok/hello.nm"),(".","run --platform linux --arch c --in code/code.nm"),
# (No library anywhere above the file.)
("../bare","check --in x/a.nm"),("../bare","format --in x --check")]
only=sys.argv[1:]
dirs=[setup("ts"),setup("nm")]
bad=0
for cwd,c in cases:
    if only and not any(o in c for o in only): continue
    got=[]
    for d,cmd in zip(dirs,(ts,[port])):
        p=subprocess.run(cmd+c.split(),cwd=f"{d}/{cwd}",capture_output=True,text=True,env={**os.environ,"NO_COLOR":"1","PWD":"/"})
        t=lambda s:re.sub(r"(?<![\w.])[\d.]+m?s\b","T",s.replace(f"/clicmp/{'ts' if d==dirs[0] else 'nm'}/","/D/").replace("/private/tmp","/tmp"))
        got.append((p.returncode,t(p.stdout),t(p.stderr)))
    if got[0]!=got[1]:
        bad+=1; print("DIFF",cwd,c)
        for a,b,n in zip(got[0],got[1],("code","out","err")):
            if a!=b: print("  ",n,"\n    ts:",repr(a)[:600],"\n    nm:",repr(b)[:600])
    else: print("same",cwd,c,"->",got[0][0])
for r,ds,fs in os.walk(dirs[0]):
    if "core" in ds: ds.remove("core")
    ds[:]=[x for x in ds if not x.endswith(".dSYM")]
    for f in fs:
        a=f"{r}/{f}"; b=a.replace("/clicmp/ts/","/clicmp/nm/")
        if not os.path.exists(b): print("missing",b); continue
        x=open(a,"rb").read().replace(b"/clicmp/ts/",b"/D/"); y=open(b,"rb").read().replace(b"/clicmp/nm/",b"/D/")
        if x!=y and not f.endswith(".o") and x[:4]!=b"\xcf\xfa\xed\xfe": print("file differs",a)
print("bad",bad)
