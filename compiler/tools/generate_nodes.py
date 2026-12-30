# Writes compiler/src/nodes.nm and dump_ast.nm, and nodes.json for compare_ast.mts.
# Run from the repository root: python3 compiler/tools/generate_nodes.py
import json,re
# kinds: n node, t type, p pattern, s string, b bool, i int(-1), N node list, T type list, P pattern list, S strings, I ints,
# H hidden node list (not a child), V visibility, D declaration, K storage kind, ST/RT/HR live on BaseNode, W:<wrapper>[] list, w:<wrapper> single flag
W={
"AttributeValue":"kind:s text:s start:i",
"AttributeMeta":"name:s values:W:AttributeValue start:i",
"MatchCase":"match_value:n branch:n params:S param_starts:I pattern:p guard:n",
"AnonField":"name:s value:n type:t",
"EnumCase":"name:s params:H start:i doc:s",
"TypeCase":"name:s types:T",
"CaseInfo":"start:i doc:s",
"FormatSpec":"align:s zero:b width:i precision:i base:s pattern:s text:s start:i",
"PragmaBranch":"condition:n block:n",
"SwitchCase":"condition:n branch:n",
"PatternField":"name:s pattern:p",
}
BASE="doc:s is_moved:b attrs:W:AttributeMeta"
TYPE="name:s qualifier:s is_static:b start:i storage_kind:K is_ref:b is_pointer:b is_const_ref:b is_result_form:b is_composed_error_set:b length:n is_return_type:b is_nullable:b type_args:T func_params:H has_func_params:F func_return_type:t tuple_types:T elem:t view_of_elements:b is_nullable_array:b enum_cases:W:TypeCase case_enum:s case_name:s"
PATTERN="kind:s name:s start:i node:n low:n high:n inclusive:b case_node:n args:P has_args:F fields:W:PatternField alts:P"
# name: (node_type, struct, ctor params, fields)
N=[
("access_field","access_field","AccessField","name type","name:s type:t is_destructure:b destructure_index:i is_destructure_rename:b destructure_move:b"),
("access_func","access_func","AccessFunctionCall","name","name:s type:t params:N type_args:T is_static:b param_names:S ref_param_indices:I move_param_indices:I swap_indices:I swap_values:H synthesized_access:b is_with_slot:b"),
("access","access","Access","target access","target:n access:n"),
("anon_struct","anon_struct","AnonStruct","","fields:W:AnonField base:n type:t"),
("array","array","ArrayValues","","values:N type:t"),
("assign","assign","Assignment","left_value right_value operator","left_value:n right_value:n operator:s swap_value:n"),
("async_block","async_block","AsyncBlock","","statements:ST timeout:n nursery_name:s is_expression:b"),
("bitset","bitset","Bitset","visibility name","visibility:V name:s cases:S case_info:W:CaseInfo checked:b"),
("branch","branch","Branch","","statements:ST is_early_exit:b"),
("break","break","Break","",""),
("cast","cast","Cast","value target_type","value:n target_type:t type:t"),
("continue","continue","Continue","",""),
("declaration","declare","Declaration","visibility declaration name type value","visibility:V declaration:D keyword_start:i keyword_text:s is_readonly:b is_view_keyword:b is_ref_binding:b name:s type:t value:n constraint:n name_start:i comptime_name:s type_start:i func_params:N has_func_params:F func_return_type:t swap_value:n"),
("enum_case_decl","enum_case_decl","EnumCaseDecl","name","name:s comptime_name:s params:N"),
("enum","enum","Enum","visibility name","visibility:V name:s cases:W:EnumCase is_owning:b type_params:S checked:b is_error:b member_pragmas:N comptime_name:s functions:N traits:S"),
("extend","extend","Extend","visibility name","visibility:V name:s comptime_name:s functions:N traits:S trait_args:TL"),
("for_loop","for","ForLoop","item list update","item:n list:n update:n statements:ST item_is_ref:b"),
("func_call","func_call","FunctionCall","name type","name:s qualifier:s type:t params:N is_static:b type_args:T param_names:S ref_param_indices:I move_param_indices:I swap_indices:I swap_values:H format_specs:W:FormatSpec"),
("func","func","Function","visibility name return_type","visibility:V name:s return_type:RT params:N statements:ST has_body:b has_return:HR is_arrow_body:b return_type_start:i params_end:i out_end:i out_has_contract:b is_static:b is_inline:b is_foreign:b is_unsafe:b is_closure:b returns_move:b returns_borrow:b out_start:i return_slot_start:i foreign_copies_return:b type_params:S label_name:s comptime_name:s return_constraint:n length_effects:N returns_result:b unit_result:b result_error_types:T"),
("grouped","grouped","Grouped","value","value:n"),
("if_else","if","IfElse","condition if_branch else_branch","condition:n return_type:RT if_branch:n else_branch:n has_return:HR early_exit_binding:s in_statement_position:b"),
("import","import","Import","name","name:s"),
("index","index","Index","target index","target:n index:n type:t"),
("let","let","Let","value","value:n type:t async_yield:b"),
("match","match","Match","value","value:n cases:W:MatchCase else_branch:n return_type:RT has_return:HR from_early_exit:b from_try:b is_statement:b in_statement_position:b"),
("block","block","NestedBlock","","statements:ST with_target_text:s with_target_start:i with_binding:s with_binding_start:i"),
("null_access","null_access","NullAccess","target access","target:n access:n type:t"),
("op","op","Operation","op left_value right_value","op:s left_value:n moves_left:b right_value:n type:t unchecked_ok:b unchecked_from_call:b early_exit_refusal:s"),
("panic","panic","Panic","message","message:s"),
("param","param","Parameter","name type","declaration:D name:s type:t default_value:n constraint:n type_start:i name_start:i default_value_start:i is_self_param:b is_ref:b is_comptime_type:b is_variadic:b field_set:S has_field_set:F field_set_span_start:i field_set_span_end:i comptime_name:s comptime_type_template:s func_params:N has_func_params:F func_return_type:t"),
("pragma_error","pragma_error","PragmaError","message","message:s message_expr:n"),
("pragma_for","pragma_for","PragmaFor","binding iterable block","binding:s iterable:n block:n"),
("pragma_if","pragma_if","PragmaIf","","branches:W:PragmaBranch statements:ST"),
("range","range","Range","left_value right_value","left_value:n right_value:n type:t"),
("raw","raw","Raw","value is_c scope","value:s is_c:b scope:s"),
("return","return","Return","value","value:n type:t"),
("root","root","Root","","imports:N statements:ST"),
("struct","struct","Struct","visibility name","visibility:V name:s traits:S trait_args:TL fields:N functions:N type_params:S type_param_bounds:SL is_simple_type:b is_owning:b member_pragmas:N comptime_name:s"),
("switch","switch","Switch","","cases:W:SwitchCase else_branch:n return_type:RT has_return:HR is_statement:b"),
("todo","todo","Todo","message","message:s"),
("trait","trait","Trait","visibility name","visibility:V name:s fields:N functions:N type_params:S member_pragmas:N comptime_name:s"),
("unsafe_block","unsafe","UnsafeBlock","","statements:ST"),
("value","value","Value","value type","early_exit_transfer:b takes_temp:b early_exit_copy:b value:s qualifier:s type:t type_args:T"),
("while_loop","while","WhileLoop","condition update","condition:n update:n statements:ST"),
]
KW=set("pub private internal readonly struct class trait enum error bitset extend func var const mv ref out view import return if else switch match try catch case for of while break continue async panic todo let as swap foreign unsafe true false null self type".split())
def fs(x):
    r=[]
    for f in x.split():
        a=f.split(":"); r.append((a[0],a[1],a[2] if len(a)>2 else ""))
    return r
json.dump({"W":{k:fs(v) for k,v in W.items()},"BASE":fs(BASE),"TYPE":fs(TYPE),"PATTERN":fs(PATTERN),"N":{n[1]:fs(n[4]) for n in N}},open("compiler/tools/nodes.json","w"))

OMIT={"declare":"constraint","func":"is_foreign is_unsafe is_closure type_params label_name","func_call":"qualifier","value":"qualifier","anon_struct":"base","branch":"is_early_exit","switch":"is_statement","null_access":"type","block":"with_target_text with_target_start with_binding with_binding_start","enum_case_decl":""}
ATTRS={"declare","func","struct"}
def rec(k): return "copy_"+re.sub(r"(?<!^)([A-Z])",r"_\1",k).lower()
def clone_lines(F,src,dst):
    r=[]
    for f,k,x in F:
        a=f"{src}.{f}"
        if k in("b","F","i","V","D","K"): r.append(f"{dst}.{f} = {a}"); continue
        t=f"{f}_"
        if k=="s": r+= [f"const {t} = {a}.copy()",f"{dst}.{f} = mv {t}"]
        elif k in("n","t","p"):
            fn={"n":"clone_node","t":"clone_type","p":"clone_pattern"}[k]
            r+=[f"const {t} = {fn}({a})",f"{dst}.{f} = {t}"]
        elif k in("S","I"): r+=[f"const {t} = {a}.copy()",f"{dst}.{f} = mv {t}"]
        else:
            fn={"N":"clone_nodes","H":"clone_nodes","T":"clone_types","P":"clone_patterns","TL":"copy_type_lists","SL":"copy_string_lists","W":(rec(x)+"s") if k=="W" else ""}[k]
            r+=[f"const {t} = {fn}({a}.copy())" if k in("N","H","T","P") else f"const {t} = {fn}({a})",f"{dst}.{f} = mv {t}"]
    return r
o=[]; w=o.append
DECL={"n":"pub var {0} = 0","t":"pub var {0} = 0","p":"pub var {0} = 0","s":'pub mv {0} = ""',"b":"pub var {0} = false","F":"pub var {0} = false","i":"pub var {0} = -1",
"N":"pub mv {0} = List<int>()","T":"pub mv {0} = List<int>()","P":"pub mv {0} = List<int>()","H":"pub mv {0} = List<int>()","I":"pub mv {0} = List<int>()","S":"pub mv {0} = List<string>()",
"V":"pub var Visibility {0} = .private","D":"pub var Declaration {0} = .const","K":"pub var StorageKind {0} = .none",
"TL":"pub mv {0} = List<TypeList>()","SL":"pub mv {0} = List<StringList>()"}
PT={"n":"int","t":"int","p":"int","s":"mv string","b":"bool","i":"int","V":"Visibility","D":"Declaration"}
def struct(name,fields,doc,mvs=True):
    w(f"/** {doc} **/"); w(f"pub mv struct {name} {{")
    for f,k,x in fields:
        if k in("ST","RT","HR"): continue
        w("\t"+(f"pub mv {f} = List<{x}>()" if k=="W" else DECL[k].format(f)))
    w("}"); w("")
w("""import System

// The AST: a port of src/nodes/.
//
// The TypeScript nodes are a graph of objects that point at each other freely.
// Here every node, type and match pattern lives in an arena in the global
// `ast`, and a reference to one is its `int` id. Conventions:
//
// - `node.x` is `ast.<kind>(node).x`; fields every node has are on `ast.node`.
// - Id 0 is `undefined`. So are "" for a string, -1 for an offset and an empty
//   list, unless a `has_` flag beside the field says otherwise.
// - Don't hold a `ref` to a node across a call that may change the AST: go
//   through `ast` again, which costs two indexed loads.
// - `statements`, `return_type` and `has_return` sit on the base node, because
//   the parser reads them on whatever block or returning node is on top.
//
// Only the fields the parser sets are here; each later pass adds its own.
""")
w("pub enum NodeType: Equatable {\n\tcase none")
for n in N: w(f"\tcase {n[1]}")
w("}\n")
w("pub enum Visibility: Equatable {\n\tcase private\n\tcase pub\n\tcase internal\n}\n")
w("pub enum Declaration: Equatable {\n\tcase const\n\tcase var\n\tcase mv\n\tcase view\n\tcase ref\n}\n")
w("/** The storage form of a type; see src/nodes/Type.ts. **/\npub enum StorageKind: Equatable {\n\tcase none\n\tcase stack_array\n\tcase heap_array\n\tcase view\n}\n")
def namer(fn,en,cases,none=None):
    w(f"pub func {fn} = ({en} value, ref out string) {{\n\treturn match value {{")
    for c in cases: w(f'\t\tcase .{c} -> "{"" if c==none else c}"')
    w("\t}\n}\n")
namer("node_type_name","NodeType",["none"]+[n[1] for n in N])
namer("visibility_name","Visibility",["private","pub","internal"])
namer("declaration_name","Declaration",["const","var","mv","view","ref"])
namer("storage_kind_name","StorageKind",["none","stack_array","heap_array","view"],"none")
w("/** `(Type[] | undefined)[]` needs a named element type. **/\npub mv struct TypeList {\n\tpub mv items = List<int>()\n}\n")
w("/** `string[][]` likewise. **/\npub mv struct StringList {\n\tpub mv items = List<string>()\n}\n")
order=["AttributeValue","AttributeMeta","MatchCase","AnonField","EnumCase","TypeCase","CaseInfo","FormatSpec","PragmaBranch","SwitchCase","PatternField"]
for k in order: struct(k,fs(W[k]),f"A plain (non-node) `{k}` record.")
w("""/** What every node has. **/
pub mv struct BaseNode {
	pub var NodeType node_type
	pub var int start
	/** This node's index in its kind's arena. **/
	pub var int slot
	pub mv string doc = ""
	pub var is_moved = false
	pub mv attrs = List<AttributeMeta>()
	pub mv statements = List<int>()
	pub var return_type = 0
	pub var has_return = false
}
""")
struct("Type",fs(TYPE),"A type; see src/nodes/Type.ts for what each field means.")
s=o.pop();e=o.pop() # reopen Type to add accessors
w("""
	pub func is_array = (self, out bool) {
		return self.storage_kind == .stack_array || self.storage_kind == .heap_array
	}

	pub func is_array_heap = (self, out bool) => self.storage_kind == .heap_array

	pub func is_view = (self, out bool) => self.storage_kind == .view
}
""")
struct("MatchPattern",fs(PATTERN),"A match arm pattern; `kind` names the variant.")
for n in N:
    if [f for f in fs(n[4]) if f[1] not in("ST","RT","HR")]: struct(n[2]+"Node",fs(n[4]),f"See src/nodes/{n[2]}Node.ts.")
has=lambda n: any(f[1] not in("ST","RT","HR") for f in fs(n[4]))
w("pub mv struct Ast {\n\tmv nodes = List<Box<BaseNode>>()\n\tmv types = List<Box<Type>>()\n\tmv patterns = List<Box<MatchPattern>>()")
for n in N:
    if has(n): w(f"\tmv {n[0]}_nodes = List<Box<{n[2]}Node>>()")
w("""
	/** Id 0 of each arena is `undefined`, so nothing real may take it. **/
	pub func reserve_zero = (ref self {nodes, types, patterns}) {
		if self.nodes.length == 0 {
			self.nodes.push(Box<BaseNode>(BaseNode(.none, 0, 0)))
			self.types.push(Box<Type>(Type()))
			self.patterns.push(Box<MatchPattern>(MatchPattern()))
		}
	}

	pub func node_count = (self, out int) => self.nodes.length

	pub func node = (self, int id, ref out Box<BaseNode>) {
		return self.nodes.at_or_panic(id)
	}

	pub func type = (self, int id, ref out Box<Type>) {
		return self.types.at_or_panic(id)
	}

	pub func pattern = (self, int id, ref out Box<MatchPattern>) {
		return self.patterns.at_or_panic(id)
	}

	/** The arena index of `id`, which must be a `kind` node. **/
	func slot = (self, int id, NodeType kind, out int) {
		if self.nodes.at_or_panic(id).node_type != kind {
			panic("AST node read as the wrong kind")
		}
		return self.nodes.at_or_panic(id).slot
	}

	pub func new_type = (ref self {types}, mv string name, out int) {
		const id = self.types.length
		var type_ = Type()
		type_.name = mv name
		self.types.push(Box<Type>(mv type_))
		return id
	}

	pub func new_pattern = (ref self {patterns}, mv string kind, int start, out int) {
		const id = self.patterns.length
		var made = MatchPattern()
		made.kind = mv kind
		made.start = start
		self.patterns.push(Box<MatchPattern>(mv made))
		return id
	}

	func new_node = (ref self {nodes}, NodeType kind, int start, int slot, out int) {
		const id = self.nodes.length
		self.nodes.push(Box<BaseNode>(BaseNode(kind, start, slot)))
		return id
	}
""")
def pn(f): return f+"_" if f in KW else f
for n in N:
    nm,nt,st,ct,fl=n; F=fs(fl); kinds={f[0]:f[1] for f in F}
    if has(n):
        w(f"\tpub func {nm} = (self, int id, ref out Box<{st}Node>) {{\n\t\treturn self.{nm}_nodes.at_or_panic(self.slot(id, .{nt}))\n\t}}\n")
    ps=[];body=[];post=[]
    for c in ct.split():
        k=kinds[c]
        t="int" if k=="RT" else PT[k]
        ps.append(f"{t} {pn(c)}")
        if k=="RT": post.append(f"self.nodes.at_or_panic(id).{c} = {pn(c)}")
        elif k=="s": body.append(f"made.{c} = mv {pn(c)}")
        else: body.append(f"made.{c} = {pn(c)}")
    for f,k,x in F:
        if f=="type":
            if "type" in ct.split(): body=[b for b in body if not b.startswith("made.type =")]+['made.type = type_\n\t\tif type_ == 0 {\n\t\t\tmade.type = self.new_type("")\n\t\t}']
            elif nm not in("anon_struct","index"): body.append('made.type = self.new_type("")' if nm!="cast" else "made.type = target_type")
        if k=="RT" and f not in ct.split(): post.append('const no_type = self.new_type("")\n\t\tself.nodes.at_or_panic(id).return_type = no_type')
    sets=["nodes"]+([f"{nm}_nodes"] if has(n) else [])+(["types"] if any("new_type" in b for b in body+post) else [])
    w(f"\tpub func new_{nm} = (ref self {{{', '.join(sets)}}}, int start{''.join(', '+p for p in ps)}, out int) {{")
    if has(n):
        w(f"\t\tvar made = {st}Node()"); 
        for b in body: w("\t\t"+b)
        w(f"\t\tconst slot = self.{nm}_nodes.length\n\t\tself.{nm}_nodes.push(Box<{st}Node>(mv made))")
        w(f"\t\tconst id = self.new_node(.{nt}, start, slot)")
    else: w(f"\t\tconst id = self.new_node(.{nt}, start, 0)")
    for b in post: w("\t\t"+b)
    w("\t\treturn id\n\t}\n")
o.pop(); w("\t\treturn id\n\t}\n}\n")
w("""/** The AST of the compilation in progress. **/
pub var ast = Ast()

/** A node that has the usual empty type, `new Type("")`. **/
pub func push_if_node = (ref List<int> out_, int node) {
	if node != 0 {
		out_.push(node)
	}
}

pub func push_all = (ref List<int> out_, List<int> nodes) {
	for i of 0..nodes.length {
		push_if_node(ref out_, nodes.at_or_panic(i))
	}
}

func push_type_length = (ref List<int> out_, int type_) {
	if type_ != 0 {
		push_if_node(ref out_, ast.type(type_).length)
	}
}

func push_type_lengths = (ref List<int> out_, List<int> types) {
	for i of 0..types.length {
		push_type_length(ref out_, types.at_or_panic(i))
	}
}

/**
 * The direct children of `node`, in the order src/nodes/child_nodes.ts finds
 * them (field declaration order): node fields, lists of nodes, the nodes in
 * plain wrapper records, and the `length` of a type.
 **/
pub func child_nodes = (int node, out List<int>) {
	var found = List<int>()
	match ast.node(node).node_type {""")
for n in N:
    nm=n[0]; L=[]
    for f,k,x in fs(n[4]):
        a=f"ast.{nm}(node).{f}"
        if k=="n": L.append(f"push_if_node(ref found, {a})")
        elif k=="N": L.append(f"push_all(ref found, {a})")
        elif k=="t": L.append(f"push_type_length(ref found, {a})")
        elif k=="T": L.append(f"push_type_lengths(ref found, {a})")
        elif k=="ST": L.append("push_all(ref found, ast.node(node).statements)")
        elif k=="RT": L.append("push_type_length(ref found, ast.node(node).return_type)")
        elif k=="W":
            inner=[g for g in fs(W[x]) if g[1]=="n"]
            if inner:
                L.append(f"for i of 0..{a}.length {{")
                for g in inner: L.append(f"\tpush_if_node(ref found, {a}.at_or_panic(i).{g[0]})")
                L.append("}")
    if L:
        w(f"\t\tcase .{n[1]} {{"); 
        for l in L: w("\t\t\t"+l)
        w("\t\t}")
w("\t\tcase _ {}\n\t}\n\treturn found\n}\n")
w("""func replace_in_list = (List<int> nodes, int old, out int) {
	for i of 0..nodes.length {
		if nodes.at_or_panic(i) == old {
			return i
		}
	}
	return -1
}

/** Put `next` where `parent` holds `old` directly (not in a wrapper record). **/
pub func replace_child = (int parent, int old, int next, out bool) {
	var at = -1
	match ast.node(parent).node_type {""")
for n in N:
    nm=n[0]; L=[]
    for f,k,x in fs(n[4]):
        a=f"ast.{nm}(parent).{f}"
        if k=="n": L.append(f"if {a} == old {{\n\t\t\t\t{a} = next\n\t\t\t\treturn true\n\t\t\t}}")
        if k in("N","ST"):
            if k=="ST": a="ast.node(parent).statements"
            L.append(f"at = replace_in_list({a}, old)\n\t\t\tif at >= 0 {{\n\t\t\t\t{a}.set_or_panic(at, next)\n\t\t\t\treturn true\n\t\t\t}}")
    if L:
        w(f"\t\tcase .{n[1]} {{"); 
        for l in L: w("\t\t\t"+l)
        w("\t\t}")
w("\t\tcase _ {}\n\t}\n\treturn false\n}")

w("")
w("// Port of src/nodes/clone_node.ts, generated from the same field table. The")
w("// original leaves some fields behind (a declaration's constraint, a function's")
w("// type parameters, ...), and so does this. Every value is made before it is")
w("// stored: cloning grows the arenas, which would move a target already reached.")
w("")
for nm,ty in (("node","n"),("type","t"),("pattern","p")):
    w(f"pub func clone_{nm}s = (List<int> from, mv out List<int>) {{\n\tvar made = List<int>()\n\tfor i of 0..from.length {{\n\t\tmade.push(clone_{nm}(from.at_or_panic(i)))\n\t}}\n\treturn made\n}}\n")
w("func copy_type_lists = (List<TypeList> from, mv out List<TypeList>) {\n\tvar made = List<TypeList>()\n\tfor i of 0..from.length {\n\t\tvar one = TypeList()\n\t\tone.items = clone_types(from.at_or_panic(i).items)\n\t\tmade.push(mv one)\n\t}\n\treturn made\n}\n")
w("func copy_string_lists = (List<StringList> from, mv out List<StringList>) {\n\tvar made = List<StringList>()\n\tfor i of 0..from.length {\n\t\tvar one = StringList()\n\t\tone.items = from.at_or_panic(i).items.copy()\n\t\tmade.push(mv one)\n\t}\n\treturn made\n}\n")
for k in order:
    w(f"pub func {rec(k)}s = (List<{k}> from, mv out List<{k}>) {{\n\tvar made = List<{k}>()\n\tfor i of 0..from.length {{\n\t\tvar one = {k}()")
    for l in clone_lines(fs(W[k]),"from.at_or_panic(i)","one"): w("\t\t"+l)
    w("\t\tmade.push(mv one)\n\t}\n\treturn made\n}\n")
w('pub func clone_type = (int type_, out int) {\n\tif type_ == 0 {\n\t\treturn 0\n\t}\n\tconst made = ast.new_type("")')
TOM="qualifier is_result_form is_composed_error_set view_of_elements is_nullable_array case_name".split()
for l in clone_lines([f for f in fs(TYPE) if f[0] not in TOM],"ast.type(type_)","ast.type(made)"): w("\t"+l)
w("\treturn made\n}\n")
w('pub func clone_pattern = (int pattern, out int) {\n\tif pattern == 0 {\n\t\treturn 0\n\t}\n\tconst made = ast.new_pattern("", ast.pattern(pattern).start)')
for l in clone_lines([f for f in fs(PATTERN) if f[0]!="start"],"ast.pattern(pattern)","ast.pattern(made)"): w("\t"+l)
w("\treturn made\n}\n")
w("""/** Copy what every node has, except the fields the original drops. **/
func clone_base = (int node, int made, bool with_attrs) {
	const return_type = clone_type(ast.node(node).return_type)
	ast.node(made).return_type = return_type
	ast.node(made).has_return = ast.node(node).has_return
	const statements = clone_nodes(ast.node(node).statements.copy())
	ast.node(made).statements = mv statements
	if with_attrs {
		const attrs = copy_attribute_metas(ast.node(node).attrs)
		ast.node(made).attrs = mv attrs
	}
}
""")
w("pub func clone_node = (int node, out int) {\n\tif node == 0 {\n\t\treturn 0\n\t}\n\tconst start = ast.node(node).start\n\tvar made = 0\n\tmatch ast.node(node).node_type {\n\t\tcase .none {}")
for n in N:
    nm,nt,st,ct,fl=n
    skip=OMIT.get(nt,"").split()
    F=[f for f in fs(fl) if f[1] not in("ST","RT","HR") and f[0] not in skip]
    w(f"\t\tcase .{nt} {{")
    args=""
    for c in ct.split():
        k={f[0]:f[1] for f in fs(fl)}[c]
        args+=", "+{"s":'""',"b":"false","V":".private","D":".const"}.get(k,"0")
    w(f"\t\t\tmade = ast.new_{nm}(start{args})")
    for l in clone_lines(F,f"ast.{nm}(node)",f"ast.{nm}(made)"): w("\t\t\t"+l)
    if nt=="func": w("\t\t\tast.func(made).has_body = true")
    if any(f[1] in("ST","RT","HR") for f in fs(fl)) or nt in ATTRS: w(f"\t\t\tclone_base(node, made, {'true' if nt in ATTRS else 'false'})")
    if nt in("value","access","param"): w("\t\t\tast.node(made).is_moved = ast.node(node).is_moved")
    w("\t\t}")
w("\t}\n\treturn made\n}")
open("compiler/src/nodes.nm","w").write("\n".join(o)+"\n")

# ---- the AST dump
o=[]; w=o.append
w("""import System

// The AST as text, for comparing with the TypeScript parser's. One node or type
// per line, fields in declaration order, defaults left out.

func dump_key = (string name, ref StringBuilder sb) {
	sb.append_char(' ')
	sb.append_string_view(name)
	sb.append_char('=')
}

func dump_string = (string name, string value, ref StringBuilder sb) {
	if value != "" {
		dump_key(name, ref sb)
		sb.append_string_view(escape(value))
		sb.append_char(';')
	}
}

func dump_bool = (string name, bool value, ref StringBuilder sb) {
	if value {
		dump_key(name, ref sb)
		sb.append_char('1')
	}
}

func dump_int = (string name, int value, ref StringBuilder sb) {
	if value != -1 {
		dump_key(name, ref sb)
		sb.append_int(value)
	}
}

func dump_strings = (string name, List<string> values, ref StringBuilder sb) {
	if values.length == 0 {
		return
	}
	dump_key(name, ref sb)
	for i of 0..values.length {
		sb.append_string_view(escape(values.at_or_panic(i)))
		sb.append_char(',')
	}
}

func dump_ints = (string name, List<int> values, ref StringBuilder sb) {
	if values.length == 0 {
		return
	}
	dump_key(name, ref sb)
	for i of 0..values.length {
		sb.append_int(values.at_or_panic(i))
		sb.append_char(',')
	}
}
""")
for nm in ("node","type","pattern"):
    w(f"func dump_{nm}_field = (string name, int value, ref StringBuilder sb) {{\n\tif value != 0 {{\n\t\tdump_key(name, ref sb)\n\t\tdump_{nm}(value, ref sb)\n\t}}\n}}\n")
    w(f"func dump_{nm}s = (string name, List<int> values, ref StringBuilder sb) {{\n\tif values.length == 0 {{\n\t\treturn\n\t}}\n\tdump_key(name, ref sb)\n\tfor i of 0..values.length {{\n\t\tdump_{nm}(values.at_or_panic(i), ref sb)\n\t}}\n}}\n")
w("func dump_type_lists = (string name, List<TypeList> values, ref StringBuilder sb) {\n\tfor i of 0..values.length {\n\t\tsb.append_char('/')\n\t\tdump_types(name, values.at_or_panic(i).items, ref sb)\n\t}\n}\n")
w("func dump_string_lists = (string name, List<StringList> values, ref StringBuilder sb) {\n\tfor i of 0..values.length {\n\t\tsb.append_char('/')\n\t\tdump_strings(name, values.at_or_panic(i).items, ref sb)\n\t}\n}\n")
def dl(F,src,node=None):
    r=[]
    for f,k,x in F:
        a=f"{src}.{f}"
        if k in("ST","RT","HR"): a=f"ast.node(node).{f}"
        if k=="F": continue
        if k=="V": a=f"visibility_name({a})"
        if k=="D": a=f"declaration_name({a})"
        if k=="K": a=f"storage_kind_name({a})"
        fn={"n":"node_field","t":"type_field","RT":"type_field","p":"pattern_field","s":"string","V":"string","D":"string","K":"string","b":"bool","HR":"bool","i":"int","N":"nodes","H":"nodes","ST":"nodes","T":"types","P":"patterns","S":"strings","I":"ints","TL":"type_lists","SL":"string_lists"}.get(k) or rec(x)[5:]+"s"
        r.append(f'dump_{fn}("{f}", {a}, ref sb)')
    return r
for k in order:
    w(f"func dump_{rec(k)[5:]}s = (string name, List<{k}> values, ref StringBuilder sb) {{\n\tfor i of 0..values.length {{\n\t\tdump_key(name, ref sb)")
    for l in dl(fs(W[k]),"values.at_or_panic(i)"): w("\t\t"+l)
    w("\t}\n}\n")
w("func dump_type = (int type_, ref StringBuilder sb) {\n\tsb.append(\"\\n<\")")
for l in dl(fs(TYPE),"ast.type(type_)"): w("\t"+l)
w("\tsb.append_char('>')\n}\n")
w("func dump_pattern = (int pattern, ref StringBuilder sb) {\n\tsb.append(\"\\n{\")")
for l in dl(fs(PATTERN),"ast.pattern(pattern)"): w("\t"+l)
w("\tsb.append_char('}')\n}\n")
w("pub func dump_node = (int node, ref StringBuilder sb) {\n\tsb.append(\"\\n(\")\n\tsb.append_string_view(node_type_name(ast.node(node).node_type))\n\tsb.append_char(' ')\n\tsb.append_int(ast.node(node).start)")
for l in dl(fs(BASE),"ast.node(node)"): w("\t"+l)
w("\tmatch ast.node(node).node_type {")
for n in N:
    L=dl(fs(n[4]),f"ast.{n[0]}(node)")
    if L:
        w(f"\t\tcase .{n[1]} {{")
        for l in L: w("\t\t\t"+l)
        w("\t\t}")
w("\t\tcase _ {}\n\t}\n\tsb.append_char(')')\n}")
open("compiler/src/dump_ast.nm","w").write("\n".join(o)+"\n")
