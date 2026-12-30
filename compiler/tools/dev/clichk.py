# clichk.py: check the hand-written files (cli, dump, main, the runtime and the overrides) with only the signatures of what they call.
# ALSO: other modules to check the same way
import re,os,subprocess,shutil
S=os.environ["NOMEN_WORK"]+"/"; P=S+"new/"; D=S+"clichk/src/"
shutil.rmtree(D,ignore_errors=True); os.makedirs(D)
rt=[f[:-3] for f in os.listdir("compiler/tools/translate/runtime")]
text={f[:-3]:open(P+f).read() for f in os.listdir(P)}
keep={m:text[m] for m in os.environ.get("ALSO","").split()+rt+["cli_args","cli_paths","cli_link_flags","cli_format_errors","c_flags","format_ownership","clone_status","borrow_edges","build_c_prune_c_functions","build_common_debug_info","build"]}
defs={}
for m,t in text.items():
    if m in keep: continue
    for x in re.finditer(r"^(?:pub )?(?:mv )?(func|struct|var|const)(?: [\w<>]+)? (\w+)(?: =)?.*?(?=^\S|\Z)",t,re.M|re.S):
        b=x[0]
        if x[1] in("func","struct") and "{" in b.split("\n")[0]:
            e=t.index("\n}",x.start())+2; b=t[x.start():e]
        defs.setdefault(x[2],(x[1],b.rstrip()))
need=set(); out=[]; todo=list(keep.values())
while todo:
    for w in set(re.findall(r"\w+",re.sub(r"//.*","",todo.pop()))):
        if w in need or w not in defs: continue
        need.add(w); k,b=defs[w]
        if k=="func" and not re.match(r"(make_|copy_|with_|object_|any_|dict_)",w):
            head=b.split("\n")[0]; r=re.search(r"\bout ([\w<>]+)\)",head); head=head[:head.index(") ")+1] if False else head
            head=re.sub(r"\) (\{|=>.*)$",")",head)
            v={"int":"0","string":'""',"bool":"false","List<int>":"List<int>()"}.get(r[1] if r else "","")
            b=f"{head} {{\n\t{'return '+v if v else ''}\n}}"
        elif k=="func" and w.startswith(("object_","any_","dict_")):
            head=re.sub(r"\) (\{|=>.*)$",")",b.split("\n")[0]); r=re.search(r"\bout ([\w<>]+)\)",head)
            v={"int":"0","string":'""',"bool":"false","List<int>":"List<int>()"}.get(r[1] if r else "","")
            b=f"{head} {{\n\t{'return '+v if v else ''}\n}}"
        if k=="func": todo.append(b)
        else: todo.append(b)
        out.append(b)
for m,t in keep.items(): open(D+m+".nm","w").write(t)
open(D+"stubs.nm","w").write("import System\n\n"+"\n\n".join(out)+"\n")
