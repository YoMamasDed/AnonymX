import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'main.asm';
const DATA_BASE = 0x100;
const STACK_TOP = 0x7000;
const MEM_SIZE = 0x8000;

function compileErr(line, message) {
  return new LangError(`${FILE}:${line}: errore: ${message}`, 'compile', 0);
}

function runErr(message) {
  return new LangError(message, 'run', 0);
}

const REG32 = new Set(['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp']);
const REG16 = { ax: 'eax', bx: 'ebx', cx: 'ecx', dx: 'edx', si: 'esi', di: 'edi', bp: 'ebp', sp: 'esp' };
const REG8L = { al: 'eax', bl: 'ebx', cl: 'ecx', dl: 'edx' };
const REG8H = { ah: 'eax', bh: 'ebx', ch: 'ecx', dh: 'edx' };
const SIZE_PREFIX = /^(byte|word|dword|qword|short|near|far|ptr)\s+/i;

function isReg(name) {
  return REG32.has(name) || Object.prototype.hasOwnProperty.call(REG16, name) || Object.prototype.hasOwnProperty.call(REG8L, name) || Object.prototype.hasOwnProperty.call(REG8H, name);
}

function stripComment(line, lineNo) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ';' || ch === '#') return line.slice(0, i);
  }
  void lineNo;
  return line;
}

function splitTop(text, sep = ',') {
  const parts = [];
  let quote = null;
  let depth = 0;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < text.length) {
        cur += text[++i];
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    if (ch === sep && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== '' || parts.length) parts.push(cur.trim());
  return parts;
}

function parseStringLiteral(text, lineNo) {
  const q = text[0];
  let out = [];
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === q) {
      if (i !== text.length - 1) throw compileErr(lineNo, `caratteri inattesi dopo la stringa: '${text.slice(i + 1)}'`);
      return out;
    }
    if (ch === '\\') {
      const nx = text[i + 1];
      const map = { n: 10, t: 9, r: 13, '0': 0, '\\': 92, '"': 34, "'": 39 };
      if (nx === 'x') {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(text.slice(i + 2));
        if (!hex) throw compileErr(lineNo, 'escape \\x non valido');
        out.push(parseInt(hex[0], 16));
        i += 2 + hex[0].length;
        continue;
      }
      if (nx in map) {
        out.push(map[nx]);
        i += 2;
        continue;
      }
      throw compileErr(lineNo, `escape non valido '\\${nx}'`);
    }
    for (const b of new TextEncoder().encode(ch)) out.push(b);
    i++;
  }
  throw compileErr(lineNo, 'stringa non terminata');
}

function numberAtom(body, lineNo) {
  if (/^0x[0-9a-fA-F]+$/.test(body)) return parseInt(body.slice(2), 16);
  if (/^0b[01]+$/.test(body)) return parseInt(body.slice(2), 2);
  if (/^\d+$/.test(body)) return parseInt(body, 10);
  if (/^'.'$/.test(body)) return body.charCodeAt(1);
  return null;
}

function evalExpr(text, symbols, lineNo, dollar) {
  const s = text.trim();
  if (!s) throw compileErr(lineNo, 'espressione mancante');
  let cleaned = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cleaned += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'") {
      quote = ch;
      cleaned += ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') continue;
    if (ch === '-') {
      cleaned += '+-';
      continue;
    }
    if (ch === '+') {
      cleaned += '+';
      continue;
    }
    cleaned += ch;
  }
  const terms = cleaned.split('+').filter((t) => t !== '');
  let total = 0;
  for (const term of terms) {
    let sign = 1;
    let body = term;
    if (body.startsWith('-')) {
      sign = -1;
      body = body.slice(1);
    }
    if (!body) throw compileErr(lineNo, `espressione non valida '${text.trim()}'`);
    if (body === '$') {
      if (dollar === undefined) throw compileErr(lineNo, "'$' non è valido qui");
      total += sign * dollar;
      continue;
    }
    const num = numberAtom(body, lineNo);
    if (num !== null) {
      total += sign * num;
      continue;
    }
    const m = /^([A-Za-z_.$][\w.$]*)\*(\d+)$/.exec(body);
    if (m && symbols.has(m[1])) {
      const sym = symbols.get(m[1]);
      if (sym.kind !== 'const' && sym.kind !== 'data') throw compileErr(lineNo, `'${m[1]}' non è un valore numerico`);
      total += sign * sym.value * Number(m[2]);
      continue;
    }
    if (/^[A-Za-z_.$][\w.$]*$/.test(body)) {
      const sym = symbols.get(body);
      if (!sym) throw compileErr(lineNo, `simbolo non definito '${body}'`);
      if (sym.kind === 'const' || sym.kind === 'data') {
        total += sign * sym.value;
        continue;
      }
      if (sym.kind === 'code') {
        total += sign * sym.index;
        continue;
      }
    }
    throw compileErr(lineNo, `espressione non valida '${text.trim()}'`);
  }
  return total;
}

function parseMem(text, lineNo) {
  const inner = text.slice(1, -1).trim();
  const mem = { kind: 'mem', base: null, index: null, scale: 1, disp: 0, labelExpr: null };
  if (!inner) throw compileErr(lineNo, 'indirizzo di memoria vuoto');
  const pieces = inner.replace(/\s+/g, '').replace(/-/g, '+-').split('+').filter(Boolean);
  const dispTerms = [];
  for (const piece of pieces) {
    let sign = 1;
    let body = piece;
    if (body.startsWith('-')) {
      sign = -1;
      body = body.slice(1);
    }
    const low = body.toLowerCase();
    let m;
    if ((m = /^([a-z]{2,3})\*(\d+)$/i.exec(body))) {
      if (!isReg(m[1].toLowerCase()) || !REG32.has(m[1].toLowerCase())) throw compileErr(lineNo, `registro non valido '${m[1]}'`);
      if (mem.index) throw compileErr(lineNo, 'indirizzo con troppi registri');
      mem.index = m[1].toLowerCase();
      mem.scale = Number(m[2]);
      continue;
    }
    if ((m = /^(\d+)\*([a-z]{2,3})$/i.exec(body))) {
      if (!REG32.has(m[2].toLowerCase())) throw compileErr(lineNo, `registro non valido '${m[2]}'`);
      if (mem.index) throw compileErr(lineNo, 'indirizzo con troppi registri');
      mem.index = m[2].toLowerCase();
      mem.scale = Number(m[1]);
      continue;
    }
    if (isReg(low)) {
      if (!REG32.has(low)) throw compileErr(lineNo, `nelle parentesi servono registri a 32 bit, non '${body}'`);
      if (!mem.base) mem.base = low;
      else if (!mem.index) {
        mem.index = low;
        mem.scale = 1;
      } else throw compileErr(lineNo, 'indirizzo con troppi registri');
      continue;
    }
    dispTerms.push((sign < 0 ? '-' : '+') + body);
  }
  if (dispTerms.length) {
    const joined = dispTerms.join('').replace(/^\+/, '');
    mem.dispExpr = joined;
  }
  return mem;
}

const JCC = {
  je: 'e', jz: 'e', jne: 'ne', jnz: 'ne', jg: 'g', jnle: 'g', jge: 'ge', jnl: 'ge', jl: 'l', jnge: 'l', jle: 'le', jng: 'le',
  ja: 'a', jnbe: 'a', jae: 'ae', jnb: 'ae', jb: 'b', jnae: 'b', jbe: 'be', jna: 'be', js: 's', jns: 'ns', jo: 'o', jno: 'no', jc: 'b', jnc: 'ae',
};

function parseAsm(src) {
  const rawLines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const symbols = new Map();
  const data = [];
  const instrs = [];
  const fixups = [];
  const deferred = [];
  const secOf = (name) => {
    const n = name.toLowerCase();
    if (n.startsWith('.data') || n === 'data') return '.data';
    if (n.startsWith('.bss') || n === 'bss') return '.bss';
    return '.text';
  };
  let section = '.text';
  let entry = null;
  let labelCounter = 0;

  for (let idx = 0; idx < rawLines.length; idx++) {
    const lineNo = idx + 1;
    let rest = stripComment(rawLines[idx], lineNo).trim();
    if (!rest) continue;
    for (;;) {
      const lm = /^([A-Za-z_.$][\w.$]*):\s*(.*)$/.exec(rest);
      if (!lm) break;
      const name = lm[1];
      if (symbols.has(name)) throw compileErr(lineNo, `etichetta duplicata '${name}'`);
      if (section === '.text') {
        symbols.set(name, { kind: 'code', index: instrs.length });
        if (!entry && (name === '_start' || name === 'main' || name === 'start')) entry = instrs.length;
      } else {
        symbols.set(name, { kind: 'data', value: DATA_BASE + data.length });
      }
      rest = lm[2].trim();
      if (!rest) break;
    }
    if (!rest) continue;
    const secMatch = /^(section|segment)\s+(\S+)\s*$/i.exec(rest);
    if (secMatch) {
      section = secOf(secMatch[2]);
      continue;
    }
    if (/^(global|extern|bits|default|org)\b/i.test(rest)) continue;
    if (section !== '.text') {
      const eq = /^([A-Za-z_.$][\w.$]*)\s+(equ|=)\s+(.+)$/i.exec(rest);
      if (eq) {
        if (symbols.has(eq[1])) throw compileErr(lineNo, `simbolo duplicato '${eq[1]}'`);
        const value = evalExpr(eq[3], symbols, lineNo, DATA_BASE + data.length);
        symbols.set(eq[1], { kind: 'const', value });
        continue;
      }
      let body = rest;
      let times = 1;
      const tm = /^times\s+(\d+)\s+(.+)$/i.exec(body);
      if (tm) {
        times = Number(tm[1]);
        body = tm[2];
        if (times > 1024) throw compileErr(lineNo, 'times troppo grande per la sandbox');
      }
      const dm = /^([A-Za-z_.$][\w.$]*)?\s*(db|dw|dd|dq|resb|resw|resd)\s+(.+)$/i.exec(body);
      if (!dm) throw compileErr(lineNo, `direttiva dati non valida '${rest}'`);
      const kind = dm[2].toLowerCase();
      if (dm[1]) {
        if (symbols.has(dm[1])) throw compileErr(lineNo, `simbolo duplicato '${dm[1]}'`);
        symbols.set(dm[1], { kind: 'data', value: DATA_BASE + data.length });
      }
      const args = splitTop(dm[3]);
      for (let rep = 0; rep < times; rep++) {
        if (kind === 'resb' || kind === 'resw' || kind === 'resd') {
          const n = evalExpr(args[0], symbols, lineNo, undefined);
          const unit = kind === 'resb' ? 1 : kind === 'resw' ? 2 : 4;
          if (n < 0 || n * unit > 0x4000) throw compileErr(lineNo, 'riserva di memoria troppo grande');
          for (let k = 0; k < n * unit; k++) data.push(0);
          continue;
        }
        const size = kind === 'db' ? 1 : kind === 'dw' ? 2 : kind === 'dd' ? 4 : 8;
        for (const a of args) {
          if (a === '') continue;
          if (a[0] === '"' || a[0] === "'") {
            if (size !== 1) throw compileErr(lineNo, `le stringhe si possono usare solo con db`);
            for (const b of parseStringLiteral(a, lineNo)) data.push(b);
            continue;
          }
          let value;
          try {
            value = evalExpr(a, symbols, lineNo, undefined);
          } catch (e) {
            if (e instanceof LangError) throw compileErr(lineNo, `valore dati non valido '${a}' (si possono usare solo numeri, caratteri e costanti già definite)`);
            throw e;
          }
          for (let k = 0; k < size; k++) data.push((value >>> (8 * k)) & 0xff);
        }
      }
      continue;
    }
    const low = rest.toLowerCase();
    const firstWord = low.split(/[\s,]+/)[0];
    if (firstWord === 'rep' || firstWord === 'repe' || firstWord === 'repne' || firstWord === 'lock') rest = rest.slice(firstWord.length).trim();
    const opMatch = /^([a-z][a-z0-9]*)(?:\s+(.*))?$/i.exec(rest);
    if (!opMatch) throw compileErr(lineNo, `istruzione non valida '${rest}'`);
    const mn = opMatch[1].toLowerCase();
    const argText = (opMatch[2] || '').trim();
    const args = argText ? splitTop(argText) : [];
    instrs.push({ mn, args, rawArgs: args, line: lineNo });
    labelCounter += 0;
  }
  if (!instrs.length) throw compileErr(1, 'nessuna istruzione nella sezione .text');
  if (entry === null) entry = 0;
  if (data.length > MEM_SIZE - STACK_TOP - 0x100) throw compileErr(1, 'troppi dati per la memoria della sandbox');
  const parseOperand = (text, lineNo) => {
    let t = text.trim();
    while (SIZE_PREFIX.test(t)) t = t.replace(SIZE_PREFIX, '');
    if (!t) throw compileErr(lineNo, 'operando mancante');
    if (t[0] === '[') {
      if (t[t.length - 1] !== ']') throw compileErr(lineNo, `parentesi quadre non chiuse in '${text.trim()}'`);
      const mem = parseMem(t, lineNo);
      deferred.push({ mem, lineNo });
      return mem;
    }
    const low = t.toLowerCase();
    if (isReg(low)) return { kind: 'reg', name: low };
    if (t[0] === "'" && t.length >= 3 && t[t.length - 1] === "'") {
      const bytes = parseStringLiteral(t, lineNo);
      if (bytes.length !== 1) throw compileErr(lineNo, 'un carattere letterale deve contenere un solo carattere');
      return { kind: 'imm', text: String(bytes[0]), value: bytes[0], label: null };
    }
    if (t[0] === '"' || t[0] === "'") throw compileErr(lineNo, 'le stringhe si possono usare solo con db');
    const imm = { kind: 'imm', text: t, value: null, label: /^[A-Za-z_.$][\w.$]*$/.test(t) ? t : null };
    deferred.push({ imm, lineNo });
    return imm;
  };
  for (const ins of instrs) {
    ins.ops = ins.args.map((a) => parseOperand(a, ins.line));
  }
  for (const item of deferred) {
    if (item.mem) {
      if (item.mem.dispExpr !== undefined) item.mem.disp = evalExpr(item.mem.dispExpr, symbols, item.lineNo, undefined);
    } else {
      item.imm.value = evalExpr(item.imm.text, symbols, item.lineNo, undefined);
    }
  }
  void fixups;
  for (const ins of instrs) {
    const mn = ins.mn;
    const jump = mn === 'jmp' || mn === 'call' || mn === 'loop' || Object.prototype.hasOwnProperty.call(JCC, mn);
    if (jump) {
      if (ins.ops.length !== 1) throw compileErr(ins.line, `${mn.toUpperCase()} richiede un solo operando (etichetta)`);
      const target = ins.ops[0];
      const name = target.kind === 'imm' ? target.label : null;
      const sym = name ? symbols.get(name) : null;
      if (!sym || sym.kind !== 'code') throw compileErr(ins.line, `${mn.toUpperCase()} richiede un'etichetta valida, trovato '${ins.args[0] || ''}'`);
      ins.target = sym.index;
    }
  }
  return { instrs, data, symbols, entry };
}

export async function runAsm(code, io) {
  let prog;
  try {
    prog = parseAsm(code);
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
  const { instrs, data, entry } = prog;
  const rt = createRuntime(io, { stdin: io.stdin, syncInput: true });
  const mem = new Uint8Array(MEM_SIZE);
  for (let i = 0; i < data.length; i++) mem[DATA_BASE + i] = data[i];
  const regs = { eax: 0, ebx: 0, ecx: 0, edx: 0, esi: 0, edi: 0, ebp: 0, esp: STACK_TOP };
  const flags = { zf: false, sf: false, cf: false, of: false };
  const outChunks = [];
  const flushOut = () => {
    if (!outChunks.length) return;
    const all = [];
    for (const c of outChunks) for (const b of c) all.push(b);
    outChunks.length = 0;
    if (!all.length) return;
    let text;
    try {
      text = new TextDecoder('utf-8').decode(new Uint8Array(all));
    } catch {
      text = String.fromCharCode(...all);
    }
    io.push('log', text.replace(/\n$/, ''));
  };
  const check = (addr, size) => {
    const a = addr >>> 0;
    if (a < 0 || a + size > MEM_SIZE) throw runErr(`accesso alla memoria fuori dai limiti: 0x${a.toString(16)}`);
    return a;
  };
  const readMem = (addr, size) => {
    const a = check(addr, size);
    let v = 0;
    for (let i = 0; i < size; i++) v |= mem[a + i] << (8 * i);
    return v >>> 0;
  };
  const writeMem = (addr, size, value) => {
    const a = check(addr, size);
    for (let i = 0; i < size; i++) mem[a + i] = (value >>> (8 * i)) & 0xff;
  };
  const getReg = (name) => {
    if (REG32.has(name)) return regs[name] >>> 0;
    if (REG16[name]) return regs[REG16[name]] & 0xffff;
    if (REG8L[name]) return regs[REG8L[name]] & 0xff;
    if (REG8H[name]) return (regs[REG8H[name]] >>> 8) & 0xff;
    throw runErr(`registro sconosciuto '${name}'`);
  };
  const setReg = (name, value) => {
    const v = value >>> 0;
    if (REG32.has(name)) {
      regs[name] = v;
      return;
    }
    if (REG16[name]) {
      const cur = regs[REG16[name]] >>> 0;
      regs[REG16[name]] = ((cur & 0xffff0000) | (v & 0xffff)) >>> 0;
      return;
    }
    if (REG8L[name]) {
      const cur = regs[REG8L[name]] >>> 0;
      regs[REG8L[name]] = ((cur & 0xffffff00) | (v & 0xff)) >>> 0;
      return;
    }
    if (REG8H[name]) {
      const cur = regs[REG8H[name]] >>> 0;
      regs[REG8H[name]] = ((cur & 0xffff00ff) | ((v & 0xff) << 8)) >>> 0;
      return;
    }
    throw runErr(`registro sconosciuto '${name}'`);
  };
  const memAddr = (m) => ((m.base ? getReg(m.base) : 0) + (m.index ? getReg(m.index) * m.scale : 0) + m.disp) >>> 0;
  const opSize = (op) => {
    if (op.kind === 'reg') {
      if (REG32.has(op.name)) return 4;
      if (REG16[op.name]) return 2;
      return 1;
    }
    return null;
  };
  const readOp = (op, sizeHint) => {
    if (op.kind === 'reg') return getReg(op.name);
    if (op.kind === 'imm') return op.value >>> 0;
    const size = sizeHint || 4;
    return readMem(memAddr(op), size);
  };
  const writeOp = (op, value, sizeHint) => {
    if (op.kind === 'reg') {
      setReg(op.name, value);
      return;
    }
    if (op.kind === 'mem') {
      writeMem(memAddr(op), sizeHint || 4, value);
      return;
    }
    throw runErr('destinazione non valida (serve un registro o un indirizzo di memoria)');
  };
  const sizeFor = (a, b) => opSize(a) || opSize(b) || 4;
  const setZS = (r) => {
    const v = r >>> 0;
    flags.zf = v === 0;
    flags.sf = (v & 0x80000000) !== 0;
  };
  const signed = (v) => (v | 0);
  let pc = entry;
  let steps = 0;
  const MAX_STEPS = 2000000;
  const stackPush = (v) => {
    regs.esp = (regs.esp - 4) >>> 0;
    writeMem(regs.esp, 4, v);
  };
  const stackPop = () => {
    const v = readMem(regs.esp, 4);
    regs.esp = (regs.esp + 4) >>> 0;
    return v;
  };
  try {
    while (pc >= 0 && pc < instrs.length) {
      if (++steps > MAX_STEPS) throw runErr('esecuzione interrotta: superato il limite di istruzioni');
      const ins = instrs[pc];
      const mn = ins.mn;
      const ops = ins.ops;
      let next = pc + 1;
      if (mn === 'nop') {
        void 0;
      } else if (mn === 'mov') {
        if (ops.length !== 2) throw runErr(`riga ${ins.line}: MOV richiede due operandi`);
        const sz = sizeFor(ops[0], ops[1]);
        writeOp(ops[0], readOp(ops[1], sz), sz);
      } else if (mn === 'movzx' || mn === 'movsx') {
        if (ops.length !== 2) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede due operandi`);
        const sz = opSize(ops[1]) || 1;
        let v = readOp(ops[1], sz);
        if (mn === 'movzx') v = v & (sz === 1 ? 0xff : 0xffff);
        else v = signed(sz === 1 ? (v << 24) >> 24 : ((v << 16) >> 16)) >>> 0;
        writeOp(ops[0], v, 4);
      } else if (mn === 'lea') {
        if (ops.length !== 2 || ops[1].kind !== 'mem' || ops[0].kind !== 'reg') throw runErr(`riga ${ins.line}: LEA richiede registro, [indirizzo]`);
        setReg(ops[0].name, memAddr(ops[1]));
      } else if (mn === 'add' || mn === 'sub' || mn === 'and' || mn === 'or' || mn === 'xor') {
        if (ops.length !== 2) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede due operandi`);
        const sz = sizeFor(ops[0], ops[1]);
        const a = readOp(ops[0], sz);
        const b = readOp(ops[1], sz);
        let r;
        if (mn === 'add') {
          r = a + b;
          flags.cf = r > 0xffffffff;
          const s = signed(a) + signed(b);
          flags.of = s > 2147483647 || s < -2147483648;
        } else if (mn === 'sub') {
          r = a - b;
          flags.cf = a < b;
          const s = signed(a) - signed(b);
          flags.of = s > 2147483647 || s < -2147483648;
        } else if (mn === 'and') r = a & b;
        else if (mn === 'or') r = a | b;
        else r = a ^ b;
        r = r >>> 0;
        if (mn === 'and' || mn === 'or' || mn === 'xor') {
          flags.cf = false;
          flags.of = false;
        }
        setZS(r);
        writeOp(ops[0], r, sz);
      } else if (mn === 'inc' || mn === 'dec' || mn === 'neg' || mn === 'not') {
        if (ops.length !== 1) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede un operando`);
        const sz = opSize(ops[0]) || 4;
        const a = readOp(ops[0], sz);
        let r;
        if (mn === 'inc') r = a + 1;
        else if (mn === 'dec') r = a - 1;
        else if (mn === 'neg') r = -a;
        else r = ~a;
        r = r >>> 0;
        if (mn === 'inc' || mn === 'dec' || mn === 'neg') {
          const s = mn === 'neg' ? -signed(a) : signed(a) + (mn === 'inc' ? 1 : -1);
          flags.of = s > 2147483647 || s < -2147483648;
          if (mn === 'neg') flags.cf = a !== 0;
        }
        setZS(r);
        writeOp(ops[0], r, sz);
      } else if (mn === 'mul' || mn === 'imul' || mn === 'div' || mn === 'idiv') {
        if (ops.length !== 1) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede un operando`);
        const d = readOp(ops[0], 4) >>> 0;
        if (mn === 'mul') {
          const r = BigInt(regs.eax >>> 0) * BigInt(d);
          regs.eax = Number(r & 0xffffffffn) >>> 0;
          regs.edx = Number((r >> 32n) & 0xffffffffn) >>> 0;
        } else if (mn === 'imul') {
          const r = BigInt(signed(regs.eax)) * BigInt(signed(d));
          regs.eax = Number(r & 0xffffffffn) >>> 0;
          regs.edx = Number((r >> 32n) & 0xffffffffn) >>> 0;
        } else {
          const dv = mn === 'div' ? BigInt(regs.eax >>> 0) : BigInt(signed(regs.eax));
          const ds = mn === 'div' ? BigInt(d) : BigInt(signed(d));
          if (ds === 0n) throw runErr('divisione per zero');
          if (mn === 'div') {
            if (dv / ds > 0xffffffffn) throw runErr('overflow nella divisione');
            regs.eax = Number(dv / ds) >>> 0;
            regs.edx = Number(dv % ds) >>> 0;
          } else {
            let q = dv / ds;
            let r = dv % ds;
            if (q < -2147483648n || q > 2147483647n) throw runErr('overflow nella divisione');
            regs.eax = Number(BigInt.asUintN(32, q)) >>> 0;
            regs.edx = Number(BigInt.asUintN(32, r)) >>> 0;
          }
        }
      } else if (mn === 'shl' || mn === 'sal' || mn === 'shr' || mn === 'sar' || mn === 'rol' || mn === 'ror') {
        if (ops.length !== 2) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede due operandi`);
        const sz = opSize(ops[0]) || 4;
        const a = readOp(ops[0], sz) >>> 0;
        const cntOp = ops[1];
        const cnt = (cntOp.kind === 'reg' && cntOp.name === 'cl' ? regs.ecx & 0xff : readOp(ops[1], 1)) & 31;
        const bits = sz * 8;
        const mask = sz === 4 ? 0xffffffff : (1 << bits) - 1;
        let r;
        if (mn === 'shl' || mn === 'sal') r = (a << cnt) & mask;
        else if (mn === 'shr') r = ((a & mask) >>> cnt) & mask;
        else if (mn === 'sar') r = (signed(a) >> cnt) >>> 0;
        else if (mn === 'rol') r = ((a << cnt) | ((a & mask) >>> (bits - cnt || bits))) & mask;
        else r = (((a & mask) >>> cnt) | (a << (bits - cnt || bits))) & mask;
        r = r >>> 0;
        setZS(r);
        writeOp(ops[0], r, sz);
      } else if (mn === 'cmp' || mn === 'test') {
        if (ops.length !== 2) throw runErr(`riga ${ins.line}: ${mn.toUpperCase()} richiede due operandi`);
        const sz = sizeFor(ops[0], ops[1]);
        const a = readOp(ops[0], sz);
        const b = readOp(ops[1], sz);
        let r;
        if (mn === 'cmp') {
          r = (a - b) >>> 0;
          flags.cf = a < b;
          const s = signed(a) - signed(b);
          flags.of = s > 2147483647 || s < -2147483648;
        } else {
          r = (a & b) >>> 0;
          flags.cf = false;
          flags.of = false;
        }
        setZS(r);
      } else if (mn === 'jmp') {
        next = ins.target;
      } else if (Object.prototype.hasOwnProperty.call(JCC, mn)) {
        const c = JCC[mn];
        let take = false;
        const sf = flags.sf;
        const of = flags.of;
        if (c === 'e') take = flags.zf;
        else if (c === 'ne') take = !flags.zf;
        else if (c === 'g') take = !flags.zf && sf === of;
        else if (c === 'ge') take = sf === of;
        else if (c === 'l') take = sf !== of;
        else if (c === 'le') take = flags.zf || sf !== of;
        else if (c === 'a') take = !flags.cf && !flags.zf;
        else if (c === 'ae') take = !flags.cf;
        else if (c === 'b') take = flags.cf;
        else if (c === 'be') take = flags.cf || flags.zf;
        else if (c === 's') take = sf;
        else if (c === 'ns') take = !sf;
        else if (c === 'o') take = of;
        else if (c === 'no') take = !of;
        if (take) next = ins.target;
      } else if (mn === 'call') {
        stackPush(next);
        next = ins.target;
      } else if (mn === 'ret') {
        next = stackPop();
      } else if (mn === 'loop') {
        regs.ecx = (regs.ecx - 1) >>> 0;
        if (regs.ecx !== 0) next = ins.target;
      } else if (mn === 'push') {
        if (ops.length !== 1) throw runErr(`riga ${ins.line}: PUSH richiede un operando`);
        stackPush(readOp(ops[0], opSize(ops[0]) || 4));
      } else if (mn === 'pop') {
        if (ops.length !== 1 || ops[0].kind !== 'reg') throw runErr(`riga ${ins.line}: POP richiede un registro`);
        setReg(ops[0].name, stackPop());
      } else if (mn === 'int') {
        if (ops.length !== 1 || ops[0].kind !== 'imm') throw runErr(`riga ${ins.line}: INT richiede un numero`);
        if (ops[0].value !== 0x80) throw runErr(`interruzione ${ops[0].value} non supportata nella sandbox (usa int 0x80)`);
        const call = regs.eax >>> 0;
        if (call === 1 || call === 252 || call === 60) {
          flushOut();
          next = instrs.length;
          pc = next;
          continue;
        }
        if (call === 4) {
          if ((regs.ebx >>> 0) !== 1 && (regs.ebx >>> 0) !== 2) throw runErr(`write su descrittore ${regs.ebx >>> 0} non supportata nella sandbox`);
          const addr = check(regs.ecx >>> 0, regs.edx >>> 0);
          const bytes = [];
          for (let i = 0; i < (regs.edx >>> 0); i++) bytes.push(mem[addr + i]);
          outChunks.push(bytes);
          regs.eax = regs.edx >>> 0;
        } else if (call === 3) {
          if ((regs.ebx >>> 0) !== 0) throw runErr(`read da descrittore ${regs.ebx >>> 0} non supportata nella sandbox`);
          let line = '';
          try {
            line = rt.input.lineSync();
          } catch (e) {
            throw runErr(e && e.message ? e.message : String(e));
          }
          const bytes = Array.from(new TextEncoder().encode(line + '\n'));
          const max = regs.edx >>> 0;
          const addr = check(regs.ecx >>> 0, Math.min(max, bytes.length));
          let n = 0;
          for (const b of bytes) {
            if (n >= max) break;
            mem[addr + n] = b;
            n++;
          }
          regs.eax = n;
        } else {
          throw runErr(`chiamata di sistema ${call} non supportata nella sandbox (supportate: 1 exit, 3 read, 4 write)`);
        }
      } else if (mn === 'hlt') {
        flushOut();
        break;
      } else if (mn === 'cdq') {
        regs.edx = (regs.eax & 0x80000000) !== 0 ? 0xffffffff : 0;
      } else {
        throw runErr(`riga ${ins.line}: istruzione non supportata '${ins.mn}'`);
      }
      pc = next;
    }
    flushOut();
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    return { ok: false, result: null, error: e && e.message ? e.message : String(e), phase: 'run' };
  }
  return { ok: true, result: null, error: null, phase: 'run' };
}
