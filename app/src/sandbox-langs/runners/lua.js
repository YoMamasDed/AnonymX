import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const BLOCKED = ['os', 'package', 'debug', 'js', 'require', 'dofile', 'loadfile', 'load', 'loadstring', 'module'];

function getFengari() {
  if (typeof window !== 'undefined' && window.fengari) return window.fengari;
  if (typeof globalThis !== 'undefined' && globalThis.fengari) return globalThis.fengari;
  return null;
}

function cleanLuaMessage(msg, file) {
  let s = String(msg == null ? '' : msg);
  const tag = `[string "${file}"]`;
  if (s.startsWith(tag)) s = file + s.slice(tag.length);
  return s;
}

export async function runLua(code, io) {
  const F = getFengari();
  if (!F || !F.lua || !F.lauxlib || !F.lualib) {
    return { ok: false, result: null, error: 'Motore Lua non disponibile nella sandbox.', phase: 'compile' };
  }
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = F;
  const rt = createRuntime(io, { stdin: io.stdin, syncInput: true });
  const L = lauxlib.luaL_newstate();
  if (!L) return { ok: false, result: null, error: 'Impossibile avviare l\'interprete Lua.', phase: 'run' };
  const file = 'main.lua';
  let failed = null;
  const raise = (message) => {
    lauxlib.luaL_error(L, to_luastring(String(message).split('%').join('%%')));
  };
  try {
    lualib.luaL_openlibs(L);
    for (const name of BLOCKED) {
      lua.lua_pushnil(L);
      lua.lua_setglobal(L, to_luastring(name));
    }
    const luaStrings = (start) => {
      const n = lua.lua_gettop(L);
      const out = [];
      for (let i = start; i <= n; i++) {
        const s = lauxlib.luaL_tolstring(L, i);
        out.push(to_jsstring(s));
        lua.lua_pop(L, 1);
      }
      return out;
    };
    lua.lua_pushcfunction(L, (L1) => {
      try {
        rt.write(luaStrings(1).join('\t') + '\n');
      } catch (e) {
        failed = e instanceof LangError ? e : new LangError(e && e.message ? e.message : String(e), 'run', 0);
        raise(failed.message);
      }
      return 0;
    });
    lua.lua_setglobal(L, to_luastring('print'));
    lua.lua_pushcfunction(L, (L1) => {
      try {
        rt.write(luaStrings(1).join(''));
      } catch (e) {
        failed = e instanceof LangError ? e : new LangError(e && e.message ? e.message : String(e), 'run', 0);
        raise(failed.message);
      }
      return 0;
    });
    lua.lua_setglobal(L, to_luastring('write'));

    const readLine = () => {
      try {
        return rt.input.lineSync();
      } catch (e) {
        failed = e;
        raise(e.message);
        return null;
      }
    };
    lua.lua_newtable(L);
    lua.lua_pushcfunction(L, (L1) => {
      try {
        rt.write(luaStrings(1).join(''));
      } catch (e) {
        failed = e instanceof LangError ? e : new LangError(e && e.message ? e.message : String(e), 'run', 0);
        raise(failed.message);
      }
      return 0;
    });
    lua.lua_setfield(L, -2, to_luastring('write'));
    lua.lua_pushcfunction(L, (L1) => {
      const top = lua.lua_gettop(L1);
      const readOne = (fmt) => {
        if (fmt === '*n' || fmt === 'n') {
          const tok = (() => {
            try {
              return rt.input.tokenSync();
            } catch (e) {
              failed = e;
              raise(e.message);
              return null;
            }
          })();
          if (tok === null) return;
          const num = Number(tok);
          if (tok === '' || Number.isNaN(num)) {
            lua.lua_pushnil(L1);
            return;
          }
          lua.lua_pushnumber(L1, num);
          return;
        }
        if (fmt === '*a' || fmt === 'a') {
          const parts = [];
          for (;;) {
            try {
              parts.push(rt.input.lineSync());
            } catch {
              break;
            }
          }
          lua.lua_pushstring(L1, to_luastring(parts.join('\n')));
          return;
        }
        if (fmt === '*L' || fmt === 'L' || fmt === '*l' || fmt === 'l' || fmt === undefined) {
          const line = readLine();
          if (line === null) {
            lua.lua_pushnil(L1);
            return;
          }
          if (fmt === '*L' || fmt === 'L') lua.lua_pushstring(L1, to_luastring(line + '\n'));
          else lua.lua_pushstring(L1, to_luastring(line));
          return;
        }
        const line = readLine();
        if (line === null) {
          lua.lua_pushnil(L1);
          return;
        }
        lua.lua_pushstring(L1, to_luastring(line));
      };
      if (top < 1) {
        readOne('l');
        return 1;
      }
      const count = top;
      for (let i = 1; i <= count; i++) {
        const isStr = lua.lua_type(L1, i) === lua.LUA_TSTRING;
        const fmt = isStr ? to_jsstring(lua.lua_tostring(L1, i)) : 'l';
        readOne(fmt);
      }
      return count;
    });
    lua.lua_setfield(L, -2, to_luastring('read'));
    lua.lua_setglobal(L, to_luastring('io'));

    let budget = 400;
    lua.lua_sethook(
      L,
      () => {
        budget--;
        if (budget <= 0) {
          failed = new LangError('esecuzione interrotta: superato il limite di istruzioni', 'run', 0);
          raise(failed.message);
        }
      },
      lua.LUA_MASKCOUNT,
      5000,
    );

    const src = String(code == null ? '' : code).replace(/\r\n?/g, '\n');
    let status = lauxlib.luaL_loadbuffer(L, to_luastring(src), null, to_luastring(file));
    if (status !== lua.LUA_OK) {
      const msg = cleanLuaMessage(lua.lua_type(L, -1) === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(L, -1)) : 'errore di compilazione', file);
      lua.lua_close(L);
      return { ok: false, result: null, error: msg, phase: 'compile' };
    }
    status = lua.lua_pcall(L, 0, 0, 0);
    rt.flush();
    if (status !== lua.LUA_OK) {
      if (failed) {
        const out = failed.phase === 'compile' ? failed.message : failed.message;
        lua.lua_close(L);
        return { ok: false, result: null, error: out, phase: failed.phase || 'run' };
      }
      const raw = lua.lua_type(L, -1) === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(L, -1)) : 'errore di esecuzione';
      lua.lua_close(L);
      return { ok: false, result: null, error: cleanLuaMessage(raw, file), phase: 'run' };
    }
    lua.lua_close(L);
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    rt.flush();
    try {
      lua.lua_close(L);
    } catch {
      void 0;
    }
    if (failed) return { ok: false, result: null, error: failed.message, phase: failed.phase || 'run' };
    const msg = e && e.message ? cleanLuaMessage(e.message, file) : String(e);
    const phase = /^\s*main\.lua:\d+:/.test(msg) && /near|expected|unexpected|unfinished/.test(msg) ? 'compile' : 'run';
    return { ok: false, result: null, error: msg, phase };
  }
}
