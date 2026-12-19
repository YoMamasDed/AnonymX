export interface LangSpec {
  id: string;
  label: string;
  exts: readonly string[];
  mime: string;
  keywords: readonly string[];
  types: readonly string[];
  literals: readonly string[];
  lineComments: readonly string[];
  blocks: readonly (readonly [string, string])[];
  strings: readonly string[];
  preprocessor?: boolean;
  caseInsensitive?: boolean;
  grammar?: 'markup' | 'css' | 'markdown';
  sample: string;
}

interface LangInput {
  id: string;
  label: string;
  exts: readonly string[];
  mime: string;
  keywords?: string;
  types?: string;
  literals?: string;
  line?: readonly string[];
  blocks?: readonly (readonly [string, string])[];
  strings?: readonly string[];
  preprocessor?: boolean;
  caseInsensitive?: boolean;
  grammar?: 'markup' | 'css' | 'markdown';
  sample?: string;
}

const words = (s: string | undefined): readonly string[] => (s ? s.trim().split(/\s+/) : []);
const SLASH = [['/*', '*/']] as const;

function lang(o: LangInput): LangSpec {
  const sample = o.sample ?? '';
  return {
    id: o.id,
    label: o.label,
    exts: o.exts,
    mime: o.mime,
    keywords: words(o.keywords),
    types: words(o.types),
    literals: words(o.literals),
    lineComments: o.line ?? [],
    blocks: o.blocks ?? [],
    strings: o.strings ?? [],
    ...(o.preprocessor ? { preprocessor: true } : {}),
    ...(o.caseInsensitive ? { caseInsensitive: true } : {}),
    ...(o.grammar ? { grammar: o.grammar } : {}),
    sample,
  };
}

const jsKeywords =
  'break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await as get set interface type enum implements declare namespace abstract readonly public private protected keyof infer is asserts satisfies override';
const jsTypes =
  'string number boolean object symbol bigint any unknown never void Array Promise Record Map Set WeakMap Date RegExp Error JSON Math Object Function Boolean Number String Symbol BigInt Uint8Array Int8Array Float32Array Float64Array console window document';

const JS_LIKE = {
  keywords: jsKeywords,
  types: jsTypes,
  literals: 'true false null undefined NaN Infinity',
  line: ['//'],
  blocks: SLASH,
  strings: ['"', "'", '`'],
} as const;

const CSHARP_KEYWORDS =
  'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await record init required with get set';
const CSHARP_TYPES = 'bool byte char decimal double float int long object sbyte short string uint ulong ushort void Task List Dictionary IEnumerable Exception Console';

const C_KEYWORDS =
  'auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while _Alignas _Alignof _Atomic _Generic _Noreturn _Static_assert _Thread_local';
const C_TYPES =
  'void char short int long float double signed unsigned _Bool _Complex _Imaginary size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t bool FILE';
const C_LINE = ['//'];
const C_STRINGS = ['"', "'"];

const CPP_KEYWORDS =
  'alignas alignof and and_eq asm bitand bitor catch class compl concept consteval constexpr constinit const_cast co_await co_return co_yield decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw try typeid typename using virtual xor xor_eq';
const CPP_TYPES =
  'bool wchar_t char8_t char16_t char32_t string wstring vector map set unordered_map unordered_set pair shared_ptr unique_ptr weak_ptr optional variant size_t string_view array deque list';

const JAVA_KEYWORDS =
  'abstract assert break case catch class continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try var void volatile while yield record sealed permits non-sealed';
const JAVA_TYPES =
  'boolean byte char double float int long short String Object Integer Long Double Float Boolean Character Byte Short List ArrayList Map HashMap Set HashSet Optional Stream Exception RuntimeException System Math Thread';

const SCALA_KEYWORDS =
  'abstract case catch class def do else extends false final finally for forSome if implicit import lazy match new null object override package private protected return sealed super this throw trait try true type val var while with yield given using enum export extension then transparent inline opaque derives end';
const SCALA_TYPES = 'Int Long Short Byte Float Double Boolean Char String Unit Any Nothing List Seq Map Set Option Some None Either Future Array';

export const LANG_SPECS: readonly LangSpec[] = [
  lang({ id: 'js', label: 'JavaScript', exts: ['js', 'mjs', 'cjs', 'jsx'], mime: 'text/javascript', ...JS_LIKE, sample: 'console.log("Ciao dal sandbox!");' }),
  lang({ id: 'ts', label: 'TypeScript', exts: ['ts', 'tsx', 'mts', 'cts'], mime: 'text/x-typescript', ...JS_LIKE, sample: 'const saluti: string = "Ciao";\nconsole.log(saluti);' }),
  lang({
    id: 'python', label: 'Python', exts: ['py', 'pyw', 'pyi'], mime: 'text/x-python',
    keywords: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
    types: 'int float complex str bool list tuple dict set frozenset bytes bytearray object type range enumerate zip map filter len print open super property staticmethod classmethod self cls Exception ValueError TypeError KeyError',
    literals: 'True False None',
    line: ['#'], strings: ['"""', "'''", '"', "'"],
    sample: 'def saluta(nome):\n    print(f"Ciao, {nome}!")',
  }),
  lang({
    id: 'rust', label: 'Rust', exts: ['rs'], mime: 'text/x-rust',
    keywords: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while yield macro_rules union',
    types: 'bool char str String i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 Vec Option Result Box Rc Arc Cell RefCell HashMap HashSet BTreeMap',
    literals: 'true false None Some Ok Err',
    line: ['//'], blocks: SLASH, strings: ['"', "'"],
    sample: 'fn main() {\n    println!("Ciao, mondo!");\n}',
  }),
  lang({
    id: 'c', label: 'C', exts: ['c', 'h'], mime: 'text/x-csrc',
    keywords: C_KEYWORDS, types: C_TYPES, literals: 'NULL true false',
    line: C_LINE, blocks: SLASH, strings: C_STRINGS, preprocessor: true,
    sample: '#include <stdio.h>\n\nint main(void) {\n    printf("Ciao, mondo!\\n");\n    return 0;\n}',
  }),
  lang({
    id: 'cpp', label: 'C++', exts: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'ino'], mime: 'text/x-c++src',
    keywords: `${C_KEYWORDS} ${CPP_KEYWORDS}`, types: `${C_TYPES} ${CPP_TYPES}`, literals: 'NULL nullptr true false',
    line: C_LINE, blocks: SLASH, strings: C_STRINGS, preprocessor: true,
    sample: '#include <iostream>\n\nint main() {\n    std::cout << "Ciao, mondo!" << std::endl;\n    return 0;\n}',
  }),
  lang({
    id: 'java', label: 'Java', exts: ['java'], mime: 'text/x-java',
    keywords: JAVA_KEYWORDS, types: JAVA_TYPES, literals: 'true false null',
    line: C_LINE, blocks: SLASH, strings: C_STRINGS,
    sample: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Ciao, mondo!");\n    }\n}',
  }),
  lang({
    id: 'csharp', label: 'C#', exts: ['cs', 'csx'], mime: 'text/x-csharp',
    keywords: CSHARP_KEYWORDS, types: CSHARP_TYPES, literals: 'true false null',
    line: C_LINE, blocks: SLASH, strings: ['"', "'"], preprocessor: true,
    sample: 'using System;\n\nclass Program {\n    static void Main() {\n        Console.WriteLine("Ciao, mondo!");\n    }\n}',
  }),
  lang({
    id: 'go', label: 'Go', exts: ['go'], mime: 'text/x-go',
    keywords: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
    types: 'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any comparable',
    literals: 'true false nil iota',
    line: C_LINE, blocks: SLASH, strings: ['"', "'", '`'],
    sample: 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Ciao, mondo!")\n}',
  }),
  lang({
    id: 'kotlin', label: 'Kotlin', exts: ['kt', 'kts'], mime: 'text/x-kotlin',
    keywords: 'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg',
    types: 'Int Long Short Byte Float Double Boolean Char String Unit Any Nothing List MutableList Map MutableMap Set Array',
    literals: 'true false null', line: C_LINE, blocks: SLASH, strings: ['"', "'"],
    sample: 'fun main() {\n    println("Ciao, mondo!")\n}',
  }),
  lang({
    id: 'swift', label: 'Swift', exts: ['swift'], mime: 'text/x-swift',
    keywords: 'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private precedencegroup protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return throw switch where while as Any catch false is nil super self Self throws true try async await some any actor nonisolated isolated consuming borrowing package',
    types: 'Int UInt Int8 Int16 Int32 Int64 UInt8 UInt16 UInt32 UInt64 Float Double Bool String Character Array Dictionary Set Optional Void Never Result Error',
    literals: 'true false nil', line: C_LINE, blocks: SLASH, strings: ['"'],
    sample: 'import Foundation\n\nprint("Ciao, mondo!")',
  }),
  lang({
    id: 'ruby', label: 'Ruby', exts: ['rb', 'rake', 'gemspec'], mime: 'text/x-ruby',
    keywords: 'BEGIN END alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative include extend attr_accessor attr_reader attr_writer private protected public lambda proc',
    types: 'String Integer Float Array Hash Symbol Object', literals: 'true false nil',
    line: ['#'], strings: ['"', "'"],
    sample: 'puts "Ciao, mondo!"',
  }),
  lang({
    id: 'php', label: 'PHP', exts: ['php', 'phtml'], mime: 'text/x-php',
    keywords: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield',
    types: 'int float string bool array object mixed void never iterable callable self parent',
    literals: 'true false null TRUE FALSE NULL', line: ['//', '#'], blocks: SLASH, strings: ['"', "'"],
    sample: '<?php\necho "Ciao, mondo!\\n";',
  }),
  lang({
    id: 'bash', label: 'Shell / Bash', exts: ['sh', 'bash', 'zsh', 'ksh'], mime: 'application/x-sh',
    keywords: 'if then else elif fi for in do done while until case esac function select time coproc return exit break continue shift export local readonly declare typeset unset source alias trap set eval exec command builtin',
    types: '', literals: 'true false', line: ['#'], strings: ['"', "'", '`'],
    sample: 'echo "Ciao dal terminale virtuale"',
  }),
  lang({
    id: 'sql', label: 'SQL', exts: ['sql'], mime: 'application/sql',
    keywords: 'select from where insert into values update set delete create table drop alter add column index view trigger procedure function join left right inner outer full cross on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end primary key foreign references default unique check constraint begin commit rollback transaction asc desc replace temporary return returns declare',
    types: 'int integer bigint smallint tinyint varchar nvarchar char text date time timestamp datetime boolean decimal numeric float real double blob json uuid',
    literals: 'true false null', line: ['--'], blocks: SLASH, strings: ["'"], caseInsensitive: true,
    sample: 'SELECT nome FROM utenti WHERE attivo = 1 ORDER BY nome;',
  }),
  lang({
    id: 'json', label: 'JSON', exts: ['json', 'jsonc', 'geojson', 'webmanifest'], mime: 'application/json',
    literals: 'true false null', strings: ['"'], sample: '{\n  "nome": "AnonymX",\n  "versione": 1\n}',
  }),
  lang({
    id: 'yaml', label: 'YAML', exts: ['yml', 'yaml'], mime: 'text/yaml',
    literals: 'true false null yes no on off', line: ['#'], strings: ['"', "'"],
    sample: 'nome: AnonymX\nversione: 1',
  }),
  lang({
    id: 'toml', label: 'TOML', exts: ['toml'], mime: 'application/toml',
    literals: 'true false', line: ['#'], strings: ['"', "'"],
    sample: '[pacchetto]\nnome = "AnonymX"\nversione = "0.3.0"',
  }),
  lang({
    id: 'html', label: 'HTML', exts: ['html', 'htm', 'xhtml', 'xml', 'svg', 'vue', 'svelte'], mime: 'text/html',
    grammar: 'markup', strings: [],
    sample: '<!DOCTYPE html>\n<html>\n  <body>\n    <h1>Ciao, mondo!</h1>\n  </body>\n</html>',
  }),
  lang({
    id: 'css', label: 'CSS', exts: ['css', 'scss', 'sass', 'less'], mime: 'text/css',
    grammar: 'css', strings: [],
    sample: 'body {\n  color: #ff6600;\n  font-family: sans-serif;\n}',
  }),
  lang({
    id: 'markdown', label: 'Markdown', exts: ['md', 'markdown', 'mdx'], mime: 'text/markdown',
    grammar: 'markdown', strings: [],
    sample: '# Titolo\n\nTesto con **grassetto** e `codice`.',
  }),
  lang({
    id: 'lua', label: 'Lua', exts: ['lua'], mime: 'text/x-lua',
    keywords: 'and break do else elseif end for function goto if in local not or repeat return then until while',
    types: 'string number boolean table function thread userdata', literals: 'true false nil',
    line: ['--'], blocks: [['--[[', ']]']], strings: ['"', "'"],
    sample: 'print("Ciao, mondo!")',
  }),
  lang({
    id: 'dart', label: 'Dart', exts: ['dart'], mime: 'text/x-dart',
    keywords: 'abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield',
    types: 'int double num String bool List Map Set Future Stream Iterable Object', literals: 'true false null',
    line: C_LINE, blocks: SLASH, strings: ['"', "'"],
    sample: 'void main() {\n  print("Ciao, mondo!");\n}',
  }),
  lang({
    id: 'scala', label: 'Scala', exts: ['scala', 'sc'], mime: 'text/x-scala',
    keywords: SCALA_KEYWORDS, types: SCALA_TYPES, literals: 'true false null None Some',
    line: C_LINE, blocks: SLASH, strings: ['"', "'"],
    sample: 'object Main extends App {\n  println("Ciao, mondo!")\n}',
  }),
  lang({
    id: 'r', label: 'R', exts: ['r', 'rmd'], mime: 'text/x-r',
    keywords: 'if else repeat while function for in next break return library require',
    types: 'character numeric integer logical vector list data.frame matrix factor', literals: 'TRUE FALSE NULL NA Inf NaN',
    line: ['#'], strings: ['"', "'"],
    sample: 'cat("Ciao, mondo!\\n")',
  }),
  lang({
    id: 'perl', label: 'Perl', exts: ['pl', 'pm', 't'], mime: 'text/x-perl',
    keywords: 'my our local sub if elsif else unless while until for foreach do last next redo return use require package BEGIN END and or not eq ne lt gt le ge cmp print printf',
    types: '', literals: 'undef', line: ['#'], strings: ['"', "'"],
    sample: 'print "Ciao, mondo!\\n";',
  }),
  lang({
    id: 'haskell', label: 'Haskell', exts: ['hs', 'lhs'], mime: 'text/x-haskell',
    keywords: 'case class data default deriving do else foreign if import in infix infixl infixr instance let module newtype of then type where',
    types: 'Int Integer Float Double Bool Char String Maybe Either IO', literals: 'True False Nothing Just',
    line: ['--'], blocks: [['{-', '-}']], strings: ['"', "'"],
    sample: 'main :: IO ()\nmain = putStrLn "Ciao, mondo!"',
  }),
  lang({
    id: 'elixir', label: 'Elixir', exts: ['ex', 'exs'], mime: 'text/x-elixir',
    keywords: 'def defp defmodule defmacro defstruct defprotocol defimpl do end fn if unless else case cond with for in when receive after try rescue catch raise throw import alias use require quote unquote and or not',
    types: 'String Integer Float List Map Keyword Atom Tuple', literals: 'true false nil',
    line: ['#'], strings: ['"', "'"],
    sample: 'IO.puts("Ciao, mondo!")',
  }),
  lang({
    id: 'zig', label: 'Zig', exts: ['zig'], mime: 'text/x-zig',
    keywords: 'const var fn pub return if else while for switch break continue defer errdefer try catch orelse and or struct enum union error test comptime inline export extern packed align allowzero callconv linksection threadlocal usingnamespace nosuspend suspend resume async await anytype',
    types: 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f16 f32 f64 f80 f128 bool void noreturn type anyerror anyframe',
    literals: 'true false null undefined', line: ['//'],
    sample: 'const std = @import("std");\n\npub fn main() void {\n    std.debug.print("Ciao, mondo!\\n", .{});\n}',
  }),
  lang({
    id: 'asm', label: 'Assembly', exts: ['asm', 's', 'nasm'], mime: 'text/x-asm',
    keywords: 'mov add sub mul imul div idiv inc dec and or xor not shl shr sar cmp test jmp je jne jz jnz jg jge jl jle ja jae jb jbe call ret push pop lea nop hlt int syscall sysenter leave enter loop section global extern db dw dd dq',
    types: 'eax ebx ecx edx esi edi esp ebp ax bx cx dx al ah bl bh rax rbx rcx rdx rsp rbp r8 r9 r10 r11 r12 r13 r14 r15',
    line: [';', '#'], strings: ['"', "'"],
    sample: 'section .data\n    msg db "Ciao", 10\nsection .text\n    global _start\n_start:\n    mov eax, 1\n    int 0x80',
  }),
];

const ALIASES: Record<string, string> = {
  javascript: 'js', node: 'js', ecmascript: 'js', shell: 'bash', sh: 'bash', zsh: 'bash', terminal: 'bash', console: 'bash',
  rs: 'rust', 'c++': 'cpp', cplusplus: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'c', header: 'c',
  py: 'python', python3: 'python', rb: 'ruby', cs: 'csharp', 'c#': 'csharp', golang: 'go', kt: 'kotlin', kts: 'kotlin',
  tsx: 'ts', jsx: 'js', typescript: 'ts', yml: 'yaml', xml: 'html', svg: 'html', htm: 'html', scss: 'css', less: 'css', sass: 'css',
  sc: 'scala', hs: 'haskell', ex: 'elixir', exs: 'elixir', pl: 'perl', pm: 'perl', md: 'markdown', mdx: 'markdown',
  asm2: 'asm', nasm: 'asm', postgres: 'sql', mysql: 'sql', sqlite: 'sql', json5: 'json', jsonc: 'json', toml2: 'toml',
  rlang: 'r', plaintext: 'text', txt: 'text', plain: 'text', text: 'text',
};

const BY_ID = new Map(LANG_SPECS.map((s) => [s.id, s]));
const BY_EXT = new Map<string, LangSpec>();
for (const spec of LANG_SPECS) for (const ext of spec.exts) if (!BY_EXT.has(ext)) BY_EXT.set(ext, spec);

export function specForLang(input: string): LangSpec | null {
  const k = input.trim().toLowerCase();
  if (!k || k === 'text' || k === 'plaintext' || k === 'txt' || k === 'plain') return null;
  const id = ALIASES[k] ?? k;
  if (id === 'text') return null;
  return BY_ID.get(id) ?? null;
}

export function normalizeLang(input: string): string {
  return specForLang(input)?.id ?? 'text';
}

export function languageLabel(input: string): string {
  const spec = specForLang(input);
  if (spec) return spec.label;
  const k = input.trim();
  return k ? k.toUpperCase() : 'Testo';
}

export function extensionOf(name: string): string {
  const clean = name.trim().toLowerCase();
  if (clean.endsWith('.d.ts')) return 'ts';
  const m = /\.([a-z0-9+#_-]{1,12})$/.exec(clean);
  return m?.[1] ?? '';
}

export function languageForFile(name: string): LangSpec | null {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name;
  if (base.startsWith('.') && base.indexOf('.', 1) === -1) return null;
  return BY_EXT.get(extensionOf(base)) ?? null;
}

export function fileNameFor(input: string): string {
  const spec = specForLang(input);
  if (!spec) return 'appunti.txt';
  if (spec.id === 'js') return 'main.js';
  if (spec.id === 'bash') return 'script.sh';
  if (spec.id === 'java') return 'Main.java';
  if (spec.id === 'html') return 'index.html';
  if (spec.id === 'css') return 'stile.css';
  if (spec.id === 'sql') return 'query.sql';
  if (spec.id === 'markdown') return 'README.md';
  if (spec.id === 'json') return 'dati.json';
  return `main.${spec.exts[0] ?? 'txt'}`;
}

export function sanitizeCodeFileName(raw: string, langInput: string): string {
  const spec = specForLang(langInput);
  let name = raw.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').slice(0, 80);
  if (!name) return fileNameFor(langInput);
  const ext = extensionOf(name);
  if (spec && !spec.exts.includes(ext) && !/\./.test(name)) name = `${name}.${spec.exts[0] ?? 'txt'}`;
  return name;
}

export const FENCE_LANG_CHOICES: readonly string[] = [
  'js', 'ts', 'python', 'rust', 'c', 'cpp', 'java', 'csharp', 'go', 'kotlin', 'swift', 'ruby', 'php', 'bash',
  'sql', 'html', 'css', 'json', 'yaml', 'toml', 'markdown', 'lua', 'dart', 'scala', 'r', 'perl', 'haskell',
  'elixir', 'zig', 'asm', 'text',
];
