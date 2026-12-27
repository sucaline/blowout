/*******************************************************************************

    uBlock Origin Lite - a comprehensive, MV3-compliant content blocker
    Copyright (C) 2014-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock

*/

// Important!
// Isolate from global scope

// Start of local scope
(function uBOL_scriptletFrameworkBegin($SECRET_ID$) {

/******************************************************************************/

const scriptletGlobals = self[$SECRET_ID$] = {};

if ( typeof $SCRIPTLET_GLOBALS$ !== 'undefined' && self.$SCRIPTLET_GLOBALS$ === undefined ) {
    Object.assign(scriptletGlobals, $SCRIPTLET_GLOBALS$); // eslint-disable-line
}

/******************************************************************************/

class ArglistParser {
    constructor(separatorChar = ',', mustQuote = false) {
        this.separatorChar = this.actualSeparatorChar = separatorChar;
        this.separatorCode = this.actualSeparatorCode = separatorChar.charCodeAt(0);
        this.mustQuote = mustQuote;
        this.quoteBeg = 0; this.quoteEnd = 0;
        this.argBeg = 0; this.argEnd = 0;
        this.separatorBeg = 0; this.separatorEnd = 0;
        this.transform = false;
        this.failed = false;
        this.reWhitespaceStart = /^\s+/;
        this.reWhitespaceEnd = /(?:^|\S)(\s+)$/;
        this.reOddTrailingEscape = /(?:^|[^\\])(?:\\\\)*\\$/;
        this.reTrailingEscapeChars = /\\+$/;
    }
    nextArg(pattern, beg = 0) {
        const len = pattern.length;
        this.quoteBeg = beg + this.leftWhitespaceCount(pattern.slice(beg));
        this.failed = false;
        const qc = pattern.charCodeAt(this.quoteBeg);
        if ( qc === 0x22 /* " */ || qc === 0x27 /* ' */ || qc === 0x60 /* ` */ ) {
            this.indexOfNextArgSeparator(pattern, qc);
            if ( this.argEnd !== len ) {
                this.quoteEnd = this.argEnd + 1;
                this.separatorBeg = this.separatorEnd = this.quoteEnd;
                this.separatorEnd += this.leftWhitespaceCount(pattern.slice(this.quoteEnd));
                if ( this.separatorEnd === len ) { return this; }
                if ( pattern.charCodeAt(this.separatorEnd) === this.separatorCode ) {
                    this.separatorEnd += 1;
                    return this;
                }
            }
        }
        this.indexOfNextArgSeparator(pattern, this.separatorCode);
        this.separatorBeg = this.separatorEnd = this.argEnd;
        if ( this.separatorBeg < len ) {
            this.separatorEnd += 1;
        }
        this.argEnd -= this.rightWhitespaceCount(pattern.slice(0, this.separatorBeg));
        this.quoteEnd = this.argEnd;
        if ( this.mustQuote ) {
            this.failed = true;
        }
        return this;
    }
    normalizeArg(s, char = '') {
        if ( char === '' ) { char = this.actualSeparatorChar; }
        let out = '';
        let pos = 0;
        while ( (pos = s.lastIndexOf(char)) !== -1 ) {
            out = s.slice(pos) + out;
            s = s.slice(0, pos);
            const match = this.reTrailingEscapeChars.exec(s);
            if ( match === null ) { continue; }
            const tail = (match[0].length & 1) !== 0
                ? match[0].slice(0, -1)
                : match[0];
            out = tail + out;
            s = s.slice(0, -match[0].length);
        }
        if ( out === '' ) { return s; }
        return s + out;
    }
    leftWhitespaceCount(s) {
        const match = this.reWhitespaceStart.exec(s);
        return match === null ? 0 : match[0].length;
    }
    rightWhitespaceCount(s) {
        const match = this.reWhitespaceEnd.exec(s);
        return match === null ? 0 : match[1].length;
    }
    indexOfNextArgSeparator(pattern, separatorCode) {
        this.argBeg = this.argEnd = separatorCode !== this.separatorCode
            ? this.quoteBeg + 1
            : this.quoteBeg;
        this.transform = false;
        if ( separatorCode !== this.actualSeparatorCode ) {
            this.actualSeparatorCode = separatorCode;
            this.actualSeparatorChar = String.fromCharCode(separatorCode);
        }
        while ( this.argEnd < pattern.length ) {
            const pos = pattern.indexOf(this.actualSeparatorChar, this.argEnd);
            if ( pos === -1 ) {
                return (this.argEnd = pattern.length);
            }
            if ( this.reOddTrailingEscape.test(pattern.slice(0, pos)) === false ) {
                return (this.argEnd = pos);
            }
            this.transform = true;
            this.argEnd = pos + 1;
        }
    }
}

class JSONPath {
    static create(query) {
        const jsonp = new JSONPath();
        jsonp.compile(query);
        return jsonp;
    }
    static toJSON(obj, stringifier, ...args) {
        return (stringifier || JSON.stringify)(obj, ...args)
            .replace(/\//g, '\\/');
    }
    static keys = Object.keys;
    static entries = Object.entries;
    static hasOwn = Object.hasOwn;
    static Regex = RegExp;
    get value() {
        return this.#compiled && this.#compiled.rval;
    }
    set value(v) {
        if ( this.#compiled === undefined ) { return; }
        this.#compiled.rval = v;
    }
    get valid() {
        return this.#compiled !== undefined;
    }
    compile(query) {
        this.#compiled = undefined;
        this.v2 = query.startsWith('v2:');
        if ( this.v2 ) { query = query.slice(3); }
        const r = this.#compile(query, 0);
        if ( r === undefined ) { return; }
        if ( r.i !== query.length ) {
            let val;
            if ( query.startsWith('=', r.i) ) {
                const match = this.#reRval.exec(query.slice(r.i));
                if ( match ) {
                    r.modify = match[1];
                    val = match[2];
                } else {
                    val = query.slice(r.i+1);
                }
            } else if ( query.startsWith('+=', r.i) ) {
                r.modify = '+';
                val = query.slice(r.i+2);
            }
            try { r.rval = JSON.parse(val); }
            catch { return; }
        }
        r.v2 = this.v2;
        this.#compiled = r;
    }
    evaluate(root) {
        if ( this.valid === false ) { return []; }
        this.#root = { '$': root };
        const paths = this.#evaluate(this.#compiled.steps, []);
        this.#root = null;
        return paths;
    }
    apply(root) {
        if ( this.valid === false ) { return; }
        const { rval } = this.#compiled;
        this.#root = { '$': root };
        const paths = this.#evaluate(this.#compiled.steps, []);
        let i = paths.length
        if ( i === 0 ) { this.#root = null; return; }
        while ( i-- ) {
            const { obj, key } = this.#resolvePath(paths[i]);
            if ( obj === undefined ) { continue; }
            if ( rval !== undefined ) {
                this.#modifyVal(obj, key);
            } else if ( Array.isArray(obj) && typeof key === 'number' ) {
                obj.splice(key, 1);
            } else {
                delete obj[key];
            }
        }
        const result = this.#root['$'] ?? null;
        this.#root = null;
        return result;
    }
    dump() {
        return JSON.stringify(this.#compiled);
    }
    toJSON(obj, ...args) {
        return JSONPath.toJSON(obj, null, ...args)
    }
    get [Symbol.toStringTag]() {
        return 'JSONPath';
    }
    #UNDEFINED = 0;
    #ROOT = 1;
    #CURRENT = 2;
    #CHILDREN = 3;
    #DESCENDANTS = 4;
    #QUANTIFIER = 5;
    #reUnquotedIdentifier = /^[A-Za-z_][\w]*|^\*/;
    #reExpr = /^\s*([!=^$*]=|[<>]=?)\s*(.+?)\]/;
    #reIndice = /^-?\d+/;
    #reRval = /^=([a-z]+)\((.+)\)$/;
    #reQuantifier = /^\{(\d+|\d+,\d+|\d+,|,\d+)\};\$/;
    #root;
    #compiled;
    #compile(query, i) {
        if ( query.length === 0 ) { return; }
        const steps = [];
        let c = query.charCodeAt(i);
        if ( c === 0x24 /* $ */ ) {
            steps.push({ mv: this.#ROOT });
            i += 1;
        } else if ( c === 0x40 /* @ */ ) {
            steps.push({ mv: this.#CURRENT });
            i += 1;
        } else {
            steps.push({ mv: i === 0 ? this.#ROOT : this.#CURRENT });
        }
        let mv = this.#UNDEFINED;
        for (;;) {
            if ( i === query.length ) { break; }
            c = query.charCodeAt(i);
            if ( c === 0x20 /* whitespace */ ) {
                i += 1;
                continue;
            }
            // Dot accessor syntax
            if ( c === 0x2E /* . */ ) {
                if ( mv !== this.#UNDEFINED ) { return; }
                if ( query.startsWith('..', i) ) {
                    mv = this.#DESCENDANTS;
                    i += 2;
                } else {
                    mv = this.#CHILDREN;
                    i += 1;
                }
                continue;
            }
            if ( c === 0x3B /* ; */ ) {
                if ( query.startsWith(';$', i) === false ) { return; }
                steps.push(
                    { mv: this.#QUANTIFIER, min: 1, max: 1e6 },
                    { mv: this.#ROOT }
                );
                i += 2;
                mv = this.#UNDEFINED;
                continue;
            }
            if ( c === 0x7B /* { */ ) {
                const match = this.#reQuantifier.exec(query.slice(i));
                if ( match === null ) { return; }
                const comma = match[1].indexOf(',');
                let min, max;
                if ( comma === -1 ) {
                    min = max = parseInt(match[1]);
                } else {
                    min = parseInt(match[1].slice(0, comma)) || 0;
                    max = parseInt(match[1].slice(comma+1)) || 1e6;
                }
                steps.push(
                    { mv: this.#QUANTIFIER, min, max },
                    { mv: this.#ROOT }
                );
                i += match[0].length;
                mv = this.#UNDEFINED;
                continue;
            }
            if ( c !== 0x5B /* [ */ ) {
                if ( mv === this.#UNDEFINED ) {
                    const step = steps.at(-1);
                    if ( step === undefined ) { return; }
                    const j = this.#compileExpr(query, step, i);
                    if ( j ) { i = j; }
                    break;
                }
                const r = this.#consumeUnquotedIdentifier(query, i);
                if  ( r === undefined ) { return; }
                steps.push({ mv, k: r.s });
                i = r.i;
                mv = this.#UNDEFINED;
                continue;
            }
            // Bracket accessor syntax
            if ( mv === this.#CHILDREN ) { return; }
            if ( query.startsWith('[?', i) ) {
                const not = query.charCodeAt(i+2) === 0x21 /* ! */ ? 1 : 0;
                const j = i + 2 + not;
                const r = this.#compile(query, j);
                if ( r === undefined ) { return; }
                if ( query.startsWith(']', r.i) === false ) { return; }
                if ( not ) { r.steps.at(-1).not = true; }
                steps.push({ mv: mv || this.#CHILDREN, steps: r.steps });
                i = r.i + 1;
                mv = this.#UNDEFINED;
                continue;
            }
            if ( query.startsWith('[*]', i) ) {
                mv ||= this.#CHILDREN;
                steps.push({ mv, k: '*' });
                i += 3;
                mv = this.#UNDEFINED;
                continue;
            }
            const r = this.#consumeIdentifier(query, i+1);
            if ( r === undefined ) { return; }
            mv ||= this.#CHILDREN;
            steps.push({ mv, k: r.s });
            i = r.i + 1;
            mv = this.#UNDEFINED;
        }
        if ( steps.length === 0 ) { return; }
        if ( mv !== this.#UNDEFINED ) { return; }
        return { steps, i };
    }
    #evaluate(steps, pathin) {
        let resultset = [];
        if ( Array.isArray(steps) === false ) { return resultset; }
        for ( const step of steps ) {
            switch ( step.mv ) {
            case this.#ROOT:
                resultset = [ [ '$' ] ];
                break;
            case this.#CURRENT:
                if ( step.op ) {
                    const { obj, key } = this.#resolvePath(pathin);
                    if ( obj === undefined ) { return []; }
                    const outcome = this.#evaluateExpr(step, obj, key);
                    if ( outcome !== true ) { break; }
                }
                resultset = [ pathin ];
                break;
            case this.#CHILDREN:
            case this.#DESCENDANTS: {
                if ( resultset.length === 0 ) { break; }
                resultset = this.#getMatches(resultset, step);
                break;
            }
            case this.#QUANTIFIER: {
                const { length } = resultset;
                if ( length < step.min || length > step.max ) { return []; }
                resultset = [];
                break;
            }
            default:
                break;
            }
        }
        return resultset;
    }
    #getMatches(listin, step) {
        const listout = [];
        for ( const pathin of listin ) {
            const { value: owner } = this.#resolvePath(pathin);
            if ( owner === undefined ) { continue; }
            if ( step.steps ) {
                this.#getMatchesFromExpr(pathin, step, owner, listout);
                continue;
            }
            const iter = this.#expandKey(owner, step.k);
            if ( iter ) {
                for ( const k of iter ) {
                    const outcome = this.#evaluateExpr(step, owner, k);
                    if ( outcome !== true ) { continue; }
                    listout.push([ ...pathin, k ]);
                }
            }
            if ( step.mv !== this.#DESCENDANTS ) { continue; }
            for ( const { obj, key, path } of this.#getDescendants(owner, true) ) {
                const iter = this.#expandKey(obj[key], step.k);
                if ( iter === undefined ) { continue; }
                for ( const k of iter ) {
                    const outcome = this.#evaluateExpr(step, obj[key], k);
                    if ( outcome !== true ) { continue; }
                    listout.push([ ...pathin, ...path, k ]);
                }
            }
        }
        return listout;
    }
    #expandKey(owner, k) {
        if ( typeof owner !== 'object' || owner === null ) { return; }
        if ( Array.isArray(k) ) {
            const out = [];
            for ( const a of k ) {
                const iter = this.#expandKey(owner, a);
                if ( iter === undefined ) { continue; }
                out.push(...iter);
            }
            return out;
        }
        if ( typeof k === 'number' ) {
            if ( Array.isArray(owner) === false ) { return; }
            return [ k >= 0 ? k : owner.length + k ];
        }
        if ( k === '*' ) {
            if ( Array.isArray(owner) ) { return owner.keys(); }
            return JSONPath.keys(owner);
        }
        if ( k instanceof JSONPath.Regex ) {
            const out = [];
            for ( const key of JSONPath.keys(owner) ) {
                if ( k.test(key) === false ) { continue; }
                out.push(key);
            }
            return out;
        }
        return [ k ];
    }
    #getMatchesFromExpr(pathin, step, owner, out) {
        const recursive = step.mv === this.#DESCENDANTS;
        const v2 = this.#compiled.v2 || recursive || Array.isArray(owner);
        for ( const { path } of this.#getDescendants(owner, recursive) ) {
            const q = v2 ? [ ...pathin, ...path ] : pathin;
            const r = this.#evaluate(step.steps, q);
            if ( Boolean(r?.length) === false ) { continue; }
            out.push(q);
            if ( v2 === false ) { break; }
        }
    }
    #getDescendants(v, recursive) {
        const iterator = {
            next() {
                const n = this.stack.length;
                if ( n === 0 ) {
                    this.value = undefined;
                    this.done = true;
                    return this;
                }
                const details = this.stack[n-1];
                const entry = details.keys.next();
                if ( entry.done ) {
                    this.stack.pop();
                    this.path.pop();
                    return this.next();
                }
                this.path[n-1] = entry.value;
                this.value = {
                    obj: details.obj,
                    key: entry.value,
                    path: this.path.slice(),
                };
                const v = this.value.obj[this.value.key];
                if ( recursive && typeof v === 'object' && v !== null && this.seen.has(v) === false ) {
                    if ( Array.isArray(v) ) {
                        this.stack.push({ obj: v, keys: v.keys() });
                    } else {
                        this.stack.push({ obj: v, keys: JSONPath.keys(v).values() });
                    }
                    this.seen.add(v);
                }
                return this;
            },
            path: [],
            value: undefined,
            done: false,
            stack: [],
            seen: new WeakSet(),
            [Symbol.iterator]() { return this; },
        };
        if ( Array.isArray(v) ) {
            iterator.stack.push({ obj: v, keys: v.keys() });
        } else if ( typeof v === 'object' && v !== null ) {
            iterator.stack.push({ obj: v, keys: JSONPath.keys(v).values() });
        }
        return iterator;
    }
    #consumeIdentifier(query, i) {
        const keys = [];
        let needIdentifier = true;
        while ( i < query.length ) {
            const c0 = query.charCodeAt(i);
            if ( c0 === 0x5D /* ] */ ) { break; }
            if ( c0 === 0x20 /* SPACE */ ) {
                i += 1;
                continue;
            }
            if ( c0 === 0x2C /* , */ ) {
                if ( needIdentifier ) { return; }
                i += 1;
                needIdentifier = true;
                continue;
            }
            if ( c0 === 0x22 /* " */ || c0 === 0x27 /* ' */ ) {
                const r = this.#untilChar(query, c0, i+1);
                if ( r === undefined ) { return; }
                keys.push(r.s);
                i = r.i;
                needIdentifier = false;
                continue;
            }
            if ( c0 === 0x2D /* - */ || c0 >= 0x30 && c0 <= 0x39 ) {
                const match = this.#reIndice.exec(query.slice(i));
                if ( match === null ) { return; }
                const indice = parseInt(query.slice(i), 10);
                keys.push(indice);
                i += match[0].length;
                needIdentifier = false;
                continue;
            }
            if ( this.v2 ) { return; }
            const r = this.#consumeUnquotedIdentifier(query, i);
            if ( r === undefined ) { return; }
            keys.push(r.s);
            i = r.i;
        }
        if ( needIdentifier ) { return; }
        return { s: keys.length === 1 ? keys[0] : keys, i };
    }
    #consumeUnquotedIdentifier(query, i) {
        if ( query.charCodeAt(i) === 0x2F /* / */ ) {
            const r = this.#untilChar(query, 0x2F, i+1);
            if ( r === undefined ) { return; }
            let re;
            try { re = new JSONPath.Regex(r.s); } catch { return; }
            return { s: re, i: r.i };
        }
        const match = this.#reUnquotedIdentifier.exec(query.slice(i));
        if ( match === null ) { return; }
        return { s: match[0], i: i + match[0].length };
    }
    #untilChar(query, targetCharCode, i) {
        const len = query.length;
        const parts = [];
        let beg = i, end = i;
        for (;;) {
            if ( end === len ) { return; }
            const c = query.charCodeAt(end);
            if ( c === targetCharCode ) {
                parts.push(query.slice(beg, end));
                end += 1;
                break;
            }
            if ( c === 0x5C /* \ */ && (end+1) < len ) {
                const d = query.charCodeAt(end+1);
                if ( d === targetCharCode ) {
                    parts.push(query.slice(beg, end));
                    end += 1;
                    beg = end;
                }
            }
            end += 1;
        }
        return { s: parts.join(''), i: end };
    }
    #compileExpr(query, step, i) {
        if ( query.startsWith('=/', i) ) {
            const r = this.#untilChar(query, 0x2F /* / */, i+2);
            if ( r === undefined ) { return i; }
            const match = /^[i]/.exec(query.slice(r.i));
            try {
                step.rval = new JSONPath.Regex(r.s, match && match[0] || undefined);
            } catch { return; }
            step.op = 're';
            if ( match ) { r.i += match[0].length; }
            return r.i;
        }
        const match = this.#reExpr.exec(query.slice(i));
        if ( match === null ) { return; }
        const op = match[1], rval = match[2];
        if ( rval.charCodeAt(0) === 0x27 /* ' */ ) {
            const r = this.#untilChar(rval, 0x27, 1);
            if ( r === undefined ) { return; }
            step.rval = r.s;
            step.op = op;
        } else {
            try {
                step.rval = JSON.parse(rval);
                step.op = op;
            } catch { return; }
        }
        return i + match[0].length - 1;
    }
    #resolvePath(path) {
        if ( path.length === 0 ) { return { value: this.#root }; }
        const key = path.at(-1);
        let obj = this.#root
        for ( let i = 0, n = path.length-1; i < n; i++ ) {
            obj = obj[path[i]];
            if ( obj instanceof Object === false ) { return {}; }
        }
        return { obj, key, value: obj[key] };
    }
    #evaluateExpr(step, owner, k) {
        if ( owner === undefined || owner === null ) { return; }
        const hasOwn = owner[k] !== undefined || JSONPath.hasOwn(owner, k);
        if ( step.op !== undefined && hasOwn === false ) { return; }
        const target = step.not !== true;
        const v = owner[k];
        switch ( step.op ) {
        case '==': return (v === step.rval) === target;
        case '!=': return (v !== step.rval) === target;
        case  '<': return (v < step.rval) === target;
        case '<=': return (v <= step.rval) === target;
        case  '>': return (v > step.rval) === target;
        case '>=': return (v >= step.rval) === target;
        case '^=': return `${v}`.startsWith(step.rval) === target;
        case '$=': return `${v}`.endsWith(step.rval) === target;
        case '*=': return `${v}`.includes(step.rval) === target;
        case 're': return step.rval.test(`${v}`);
        default: break;
        }
        return hasOwn === target;
    }
    #modifyVal(obj, key) {
        let { modify, rval } = this.#compiled;
        if ( typeof rval === 'string' ) {
            rval = rval.replace('${now}', `${Date.now()}`);
        }
        switch ( modify ) {
        case undefined:
            obj[key] = rval;
            break;
        case '+': {
            if ( rval instanceof Object === false ) { return; }
            const lval = obj[key];
            if ( lval instanceof Object === false ) { return; }
            if ( Array.isArray(lval) ) {
                if ( Array.isArray(rval) ) {
                    lval.push(...rval); break;
                }
                lval.push(rval); break;
            }
            for ( const [ k, v ] of JSONPath.entries(rval) ) {
                lval[k] = v;
            }
            break;
        }
        case 'call': {
            const entries = rval.slice();
            if ( entries.length < 2 ) { break; }
            entries.forEach((a, i, aa) => {
                if ( a === '${obj}' ) { aa[i] = obj; }
                else if ( a === '${key}' ) { aa[i] = key; }
                else if ( a === '${val}' ) { aa[i] = obj[key]; }
            });
            const instance = entries[0] ?? self;
            instance[entries[1]](...entries.slice(2));
            break;
        }
        case 'repl': {
            const lval = obj[key];
            if ( typeof lval !== 'string' ) { return; }
            if ( this.#compiled.re === undefined ) {
                this.#compiled.re = null;
                try {
                    this.#compiled.re = rval.regex !== undefined
                        ? new JSONPath.Regex(rval.regex, rval.flags)
                        : new JSONPath.Regex(rval.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                } catch { }
            }
            if ( this.#compiled.re === null ) { return; }
            obj[key] = lval.replace(this.#compiled.re, rval.replacement);
            break;
        }
        default:
            break;
        }
    }
}

class RangeParser {
    constructor(s) {
        this.not = s.charAt(0) === '!';
        if ( this.not ) { s = s.slice(1); }
        if ( s === '' ) { return; }
        const pos = s.indexOf('-');
        if ( pos !== 0 ) {
            this.min = this.max = parseInt(s, 10) || 0;
        }
        if ( pos !== -1 ) {
            this.max = parseInt(s.slice(pos + 1), 10) || Number.MAX_SAFE_INTEGER;
        }
    }
    unbound() {
        return this.min === undefined && this.max === undefined;
    }
    test(v) {
        const n = Math.min(Math.max(Number(v) || 0, 0), Number.MAX_SAFE_INTEGER);
        if ( this.min === this.max ) {
            return (this.min === undefined || n === this.min) !== this.not;
        }
        if ( this.min === undefined ) {
            return (n <= this.max) !== this.not;
        }
        if ( this.max === undefined ) {
            return (n >= this.min) !== this.not;
        }
        return (n >= this.min && n <= this.max) !== this.not;
    }
}

function abortCurrentScript(...args) {
    runAtHtmlElementFn(( ) => {
        abortCurrentScriptFn(...args);
    });
}

function abortCurrentScriptFn(
    target = '',
    needle = '',
    context = ''
) {
    if ( typeof target !== 'string' ) { return; }
    if ( target === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-current-script', target, needle, context);
    const reNeedle = safe.patternToRegex(needle);
    const reContext = safe.patternToRegex(context);
    const thisScript = document.currentScript;
    const exceptionToken = getExceptionTokenFn();
    const scriptTexts = new WeakMap();
    const textContentGetter = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get;
    const getScriptText = elem => {
        let text = textContentGetter.call(elem);
        if ( text.trim() !== '' ) { return text; }
        if ( scriptTexts.has(elem) ) { return scriptTexts.get(elem); }
        const [ , mime, content ] = /^data:([^,]*),(.+)$/.exec(elem.src.trim()) ||
            [ '', '', '' ];
        try {
            switch ( true ) {
            case mime.endsWith(';base64'):
                text = self.atob(content);
                break;
            default:
                text = self.decodeURIComponent(content);
                break;
            }
        } catch {
        }
        scriptTexts.set(elem, text);
        return text;
    };
    const validate = ( ) => {
        const e = document.currentScript;
        if ( e instanceof HTMLScriptElement === false ) { return; }
        if ( e === thisScript ) { return; }
        if ( context !== '' && reContext.test(e.src) === false ) { return; }
        if ( safe.logLevel > 1 && context !== '' ) {
            safe.uboLog(logPrefix, `Matched src\n${e.src}`);
        }
        const scriptText = getScriptText(e);
        if ( reNeedle.test(scriptText) === false ) { return; }
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, `Matched text\n${scriptText}`);
        }
        safe.uboLog(logPrefix, 'Aborted');
        throw new ReferenceError(exceptionToken);
    };
    let currentValue = trapPropertyFn(target, {
        get: function() {
            validate();
            return currentValue;
        },
        set: function(a) {
            validate();
            currentValue = a;
        }
    }, { canThrow: true });
}

function abortOnPropertyRead(
    chain = ''
) {
    if ( typeof chain !== 'string' ) { return; }
    if ( chain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-on-property-read', chain);
    const exceptionToken = getExceptionTokenFn();
    const abort = function() {
        safe.uboLog(logPrefix, 'Aborted');
        throw new ReferenceError(exceptionToken);
    };
    const makeProxy = function(owner, chain) {
        const pos = chain.indexOf('.');
        if ( pos === -1 ) {
            const desc = Object.getOwnPropertyDescriptor(owner, chain);
            if ( !desc || desc.get !== abort ) {
                Object.defineProperty(owner, chain, {
                    get: abort,
                    set: function(){}
                });
            }
            return;
        }
        const prop = chain.slice(0, pos);
        let v = owner[prop];
        chain = chain.slice(pos + 1);
        if ( v ) {
            makeProxy(v, chain);
            return;
        }
        const desc = Object.getOwnPropertyDescriptor(owner, prop);
        if ( desc && desc.set !== undefined ) { return; }
        Object.defineProperty(owner, prop, {
            get: function() { return v; },
            set: function(a) {
                v = a;
                if ( a instanceof Object ) {
                    makeProxy(a, chain);
                }
            }
        });
    };
    const owner = window;
    makeProxy(owner, chain);
}

function abortOnPropertyWrite(
    prop = ''
) {
    if ( typeof prop !== 'string' ) { return; }
    if ( prop === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-on-property-write', prop);
    const exceptionToken = getExceptionTokenFn();
    let owner = window;
    for (;;) {
        const pos = prop.indexOf('.');
        if ( pos === -1 ) { break; }
        owner = owner[prop.slice(0, pos)];
        if ( owner instanceof Object === false ) { return; }
        prop = prop.slice(pos + 1);
    }
    delete owner[prop];
    Object.defineProperty(owner, prop, {
        set: function() {
            safe.uboLog(logPrefix, 'Aborted');
            throw new ReferenceError(exceptionToken);
        }
    });
}

function abortOnStackTrace(
    chain = '',
    needle = '',
    ...varargs
) {
    if ( typeof chain !== 'string' ) { return; }
    const safe = safeSelf();
    const needleDetails = safe.initPattern(needle, { canNegate: true });
    const extraArgs = safe.parseVarargs(varargs);
    if ( needle === '' ) { extraArgs.log = 'all'; }
    const makeProxy = function(owner, chain) {
        const pos = chain.indexOf('.');
        if ( pos === -1 ) {
            let v = owner[chain];
            Object.defineProperty(owner, chain, {
                get: function() {
                    const log = safe.logLevel > 1 ? 'all' : 'match';
                    if ( matchesStackTraceFn(needleDetails, log) ) {
                        throw new ReferenceError(getExceptionTokenFn());
                    }
                    return v;
                },
                set: function(a) {
                    const log = safe.logLevel > 1 ? 'all' : 'match';
                    if ( matchesStackTraceFn(needleDetails, log) ) {
                        throw new ReferenceError(getExceptionTokenFn());
                    }
                    v = a;
                },
            });
            return;
        }
        const prop = chain.slice(0, pos);
        let v = owner[prop];
        chain = chain.slice(pos + 1);
        if ( v ) {
            makeProxy(v, chain);
            return;
        }
        const desc = Object.getOwnPropertyDescriptor(owner, prop);
        if ( desc && desc.set !== undefined ) { return; }
        Object.defineProperty(owner, prop, {
            get: function() { return v; },
            set: function(a) {
                v = a;
                if ( a instanceof Object ) {
                    makeProxy(a, chain);
                }
            }
        });
    };
    const owner = window;
    makeProxy(owner, chain);
}

function adjustSetInterval(
    needleArg = '',
    delayArg = '',
    boostArg = ''
) {
    if ( typeof needleArg !== 'string' ) { return; }
    const safe = safeSelf();
    const reNeedle = safe.patternToRegex(needleArg);
    let delay = delayArg !== '*' ? parseInt(delayArg, 10) : -1;
    if ( isNaN(delay) || isFinite(delay) === false ) { delay = 1000; }
    let boost = parseFloat(boostArg);
    boost = isNaN(boost) === false && isFinite(boost)
        ? Math.min(Math.max(boost, 0.001), 50)
        : 0.05;
    self.setInterval = new Proxy(self.setInterval, {
        apply: function(target, thisArg, args) {
            const [ a, b ] = args;
            if (
                (delay === -1 || b === delay) &&
                reNeedle.test(a.toString())
            ) {
                args[1] = b * boost;
            }
            return target.apply(thisArg, args);
        }
    });
}

function adjustSetTimeout(
    needleArg = '',
    delayArg = '',
    boostArg = ''
) {
    if ( typeof needleArg !== 'string' ) { return; }
    const safe = safeSelf();
    const reNeedle = safe.patternToRegex(needleArg);
    let delay = delayArg !== '*' ? parseInt(delayArg, 10) : -1;
    if ( isNaN(delay) || isFinite(delay) === false ) { delay = 1000; }
    let boost = parseFloat(boostArg);
    boost = isNaN(boost) === false && isFinite(boost)
        ? Math.min(Math.max(boost, 0.001), 50)
        : 0.05;
    self.setTimeout = new Proxy(self.setTimeout, {
        apply: function(target, thisArg, args) {
            const [ a, b ] = args;
            if (
                (delay === -1 || b === delay) &&
                reNeedle.test(a.toString())
            ) {
                args[1] = b * boost;
            }
            return target.apply(thisArg, args);
        }
    });
}

function alertBuster() {
    window.alert = new Proxy(window.alert, {
        apply: function(a) {
            console.info(a);
        },
        get(target, prop) {
            if ( prop === 'toString' ) {
                return target.toString.bind(target);
            }
            return Reflect.get(target, prop);
        },
    });
}

function collateFetchArgumentsFn(resource, options) {
    const safe = safeSelf();
    const props = [
        'body', 'cache', 'credentials', 'duplex', 'headers',
        'integrity', 'keepalive', 'method', 'mode', 'priority',
        'redirect', 'referrer', 'referrerPolicy', 'url'
    ];
    const out = {};
    if ( collateFetchArgumentsFn.collateKnownProps === undefined ) {
        collateFetchArgumentsFn.collateKnownProps = (src, out) => {
            for ( const prop of props ) {
                if ( src[prop] === undefined ) { continue; }
                out[prop] = src[prop];
            }
        };
    }
    if (
        typeof resource !== 'object' ||
        safe.Object_toString.call(resource) !== '[object Request]'
    ) {
        out.url = `${resource}`;
    } else {
        let clone;
        try {
            clone = safe.Request_clone.call(resource);
        } catch {
        }
        collateFetchArgumentsFn.collateKnownProps(clone || resource, out);
    }
    if ( typeof options === 'object' && options !== null ) {
        collateFetchArgumentsFn.collateKnownProps(options, out);
    }
    return out;
}

function disableNewtabLinks() {
    document.addEventListener('click', ev => {
        let target = ev.target;
        while ( target !== null ) {
            if ( target.localName === 'a' && target.hasAttribute('target') ) {
                ev.stopPropagation();
                ev.preventDefault();
                break;
            }
            target = target.parentNode;
        }
    }, { capture: true });
}

function editInboundObjectFn(
    trusted = false,
    propChain = '',
    argPosRaw = '',
    jsonq = '',
) {
    if ( propChain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}edit-inbound-object`,
        propChain,
        jsonq
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const argPos = parseInt(argPosRaw, 10);
    if ( isNaN(argPos) ) { return; }
    const getArgPos = args => {
        if ( Array.isArray(args) === false ) { return; }
        if ( argPos >= 0 ) {
            if ( args.length <= argPos ) { return; }
            return argPos;
        }
        if ( args.length < -argPos ) { return; }
        return args.length + argPos;
    };
    const editObj = obj => {
        let clone;
        try {
            clone = safe.structuredClone(obj);
        } catch {
        }
        if ( typeof clone !== 'object' || clone === null ) { return; }
        const objAfter = jsonp.apply(clone);
        if ( objAfter === undefined ) { return; }
        safe.uboLog(logPrefix, 'Edited');
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, `After edit:\n${safe.JSON_stringify(objAfter, null, 2)}`);
        }
        return objAfter;
    };
    proxyApplyFn(propChain, function(context) {
        const i = getArgPos(context.callArgs);
        if ( i !== undefined ) {
            const objBefore = context.callArgs[i];
            if ( typeof objBefore === 'object' ) {
                const objAfter = editObj(objBefore);
                if ( objAfter ) {
                    context.callArgs[i] = objAfter;
                }
            }
        }
        return context.reflect();
    });
}

function editObjectOnSetter(...args) {
    editObjectOnSetterFn(false, ...args);
}

function editObjectOnSetterFn(
    trusted = false,
    propChain = '',
    jsonq = '',
) {
    if ( propChain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}edit-object-on-setter`,
        propChain,
        jsonq
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const editObj = objBefore => {
        const objAfter = jsonp.apply(objBefore);
        if ( objAfter === undefined ) { return; }
        safe.uboLog(logPrefix, 'Edited');
        if ( safe.logLevel <= 1 ) { return; }
        safe.uboLog(logPrefix, `After edit:\n${safe.JSON_stringify(objAfter, null, 2)}`);
    };
    let currentValue = trapPropertyFn(propChain, {
        get: function() {
            return currentValue;
        },
        set: function(a) {
            currentValue = a;
            if ( currentValue instanceof Object ) {
                editObj(currentValue);
            }
        }
    });
    if ( currentValue instanceof Object ) {
        editObj(currentValue);
    }
}

function evaldataPrune(
    rawPrunePaths = '',
    rawNeedlePaths = ''
) {
    proxyApplyFn('eval', function(context) {
        const before = context.reflect();
        if ( typeof before !== 'object' ) { return before; }
        if ( before === null ) { return null; }
        const after = objectPruneFn(before, rawPrunePaths, rawNeedlePaths);
        return after || before;
    });
}

function freezeElementProperty(
    property = '',
    selector = '',
    pattern = ''
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('freeze-element-property', property, selector, pattern);
    const matcher = safe.initPattern(pattern, { canNegate: true });
    const owner = (( ) => {
        if ( Object.hasOwn(HTMLScriptElement.prototype, property) ) {
            return HTMLScriptElement.prototype;
        }
        if ( Object.hasOwn(HTMLElement.prototype, property) ) {
            return HTMLElement.prototype;
        }
        if ( Object.hasOwn(Element.prototype, property) ) {
            return Element.prototype;
        }
        if ( Object.hasOwn(Node.prototype, property) ) {
            return Node.prototype;
        }
        return null;
    })();
    if ( owner === null ) { return; }
    const current = safe.Object_getOwnPropertyDescriptor(owner, property);
    if ( current === undefined ) { return; }
    const shouldPreventSet = (elem, a) => {
        if ( selector !== '' ) {
            if ( typeof elem.matches !== 'function' ) { return false; }
            if ( elem.matches(selector) === false ) { return false; }
        }
        return safe.testPattern(matcher, `${a}`);
    };
    Object.defineProperty(owner, property, {
        get: function() {
            return current.get
                ? current.get.call(this)
                : current.value;
        },
        set: function(a) {
            if ( shouldPreventSet(this, a) ) {
                safe.uboLog(logPrefix, 'Assignment prevented');
            } else if ( current.set ) {
                current.set.call(this, a);
            }
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Assigned:\n${a}`);
            }
            current.value = a;
        },
    });
}

function generateContentFn(trusted, directive) {
    const safe = safeSelf();
    const randomize = len => {
        const chunks = [];
        let textSize = 0;
        do {
            const s = safe.Math_random().toString(36).slice(2);
            chunks.push(s);
            textSize += s.length;
        }
        while ( textSize < len );
        return chunks.join(' ').slice(0, len);
    };
    if ( directive === 'true' ) {
        return randomize(10);
    }
    if ( directive === 'emptyObj' ) {
        return '{}';
    }
    if ( directive === 'emptyArr' ) {
        return '[]';
    }
    if ( directive === 'emptyStr' ) {
        return '';
    }
    if ( directive.startsWith('length:') ) {
        const match = /^length:(\d+)(?:-(\d+))?$/.exec(directive);
        if ( match === null ) { return ''; }
        const min = parseInt(match[1], 10);
        const extent = safe.Math_max(parseInt(match[2], 10) || 0, min) - min;
        const len = safe.Math_min(min + extent * safe.Math_random(), 500000);
        return randomize(len | 0);
    }
    if ( directive.startsWith('war:') ) {
        // TODO: resources should be fetched by messaging ISOLATED world
        return '';
    }
    if ( directive.startsWith('join:') ) {
        const parts = directive.slice(7)
                .split(directive.slice(5, 7))
                .map(a => generateContentFn(trusted, a));
        return parts.some(a => a instanceof Promise)
            ? Promise.all(parts).then(parts => parts.join(''))
            : parts.join('');
    }
    if ( trusted ) {
        return directive;
    }
    return '';
}

function getExceptionTokenFn() {
    const token = getRandomTokenFn();
    const oe = self.onerror;
    self.onerror = function(msg, ...args) {
        if ( typeof msg === 'string' && msg.includes(token) ) { return true; }
        if ( oe instanceof Function ) {
            return oe.call(this, msg, ...args);
        }
    }.bind();
    return token;
}

function getRandomTokenFn() {
    const safe = safeSelf();
    return safe.String_fromCharCode(Date.now() % 26 + 97) +
        safe.Math_floor(safe.Math_random() * 982451653 + 982451653).toString(36);
}

function jsonEdit(jsonq = '', ...varargs) {
    jsonEditFn(false, jsonq, ...varargs);
}

function jsonEditFetchRequest(jsonq = '', ...args) {
    jsonEditFetchRequestFn(false, jsonq, ...args);
}

function jsonEditFetchRequestFn(trusted, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}json-edit-fetch-request`,
        jsonq
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const filterBody = body => {
        if ( typeof body !== 'string' ) { return; }
        let data;
        try { data = safe.JSON_parse(body); }
        catch { }
        if ( data instanceof Object === false ) { return; }
        const objAfter = jsonp.apply(data);
        if ( objAfter === undefined ) { return; }
        return safe.JSON_stringify(objAfter);
    }
    const proxyHandler = context => {
        const args = context.callArgs;
        const [ resource, options ] = args;
        const bodyBefore = options?.body;
        if ( Boolean(bodyBefore) === false ) { return context.reflect(); }
        const bodyAfter = filterBody(bodyBefore);
        if ( bodyAfter === undefined || bodyAfter === bodyBefore ) {
            return context.reflect();
        }
        if ( propNeedles.size !== 0 ) {
            const props = collateFetchArgumentsFn(resource, options);
            const matched = matchObjectPropertiesFn(propNeedles, props);
            if ( matched === undefined ) { return context.reflect(); }
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
            }
        }
        safe.uboLog(logPrefix, 'Edited');
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, `After edit:\n${bodyAfter}`);
        }
        options.body = bodyAfter;
        return context.reflect();
    };
    proxyApplyFn('fetch', proxyHandler);
    proxyApplyFn('Request', proxyHandler);
}

function jsonEditFetchResponse(jsonq = '', ...args) {
    jsonEditFetchResponseFn(false, jsonq, ...args);
}

function jsonEditFetchResponseFn(trusted, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}json-edit-fetch-response`,
        jsonq
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    proxyApplyFn('fetch', function(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if ( propNeedles.size !== 0 ) {
            const props = collateFetchArgumentsFn(...args);
            const matched = matchObjectPropertiesFn(propNeedles, props);
            if ( matched === undefined ) { return fetchPromise; }
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
            }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.json().then(obj => {
                if ( typeof obj !== 'object' ) { return responseBefore; }
                const objAfter = jsonp.apply(obj);
                if ( objAfter === undefined ) { return responseBefore; }
                safe.uboLog(logPrefix, 'Edited');
                const responseAfter = Response.json(objAfter, {
                    status: responseBefore.status,
                    statusText: responseBefore.statusText,
                    headers: responseBefore.headers,
                });
                Object.defineProperties(responseAfter, {
                    ok: { value: responseBefore.ok },
                    redirected: { value: responseBefore.redirected },
                    type: { value: responseBefore.type },
                    url: { value: responseBefore.url },
                });
                return responseAfter;
            }).catch(reason => {
                safe.uboErr(logPrefix, 'Error:', reason);
                return responseBefore;
            });
        }).catch(reason => {
            safe.uboErr(logPrefix, 'Error:', reason);
            return fetchPromise;
        });
    });
}

function jsonEditFn(trusted = false, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}json-edit`,
        jsonq,
        ...varargs
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const pattern = extraArgs.matches && safe.initPattern(extraArgs.matches);
    proxyApplyFn('JSON.parse', function(context) {
        const json = context.callArgs[0];
        const obj = context.reflect();
        if ( pattern && typeof json === 'string' ) {
            if ( safe.testPattern(pattern, json) === false ) { return obj; }
        }
        const objAfter = jsonp.apply(obj);
        if ( objAfter === undefined ) { return obj; }
        safe.uboLog(logPrefix, 'Edited');
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, `After edit:\n${safe.JSON_stringify(objAfter, null, 2)}`);
        }
        return objAfter;
    });
}

function jsonEditXhrResponse(jsonq = '', ...args) {
    jsonEditXhrResponseFn(false, jsonq, ...args);
}

function jsonEditXhrResponseFn(trusted, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}json-edit-xhr-response`,
        jsonq
    );
    const xhrInstances = new WeakMap();
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const xhrDetails = { method, url };
            const matched = propNeedles.size === 0 ||
                matchObjectPropertiesFn(propNeedles, xhrDetails);
            if ( matched ) {
                if ( safe.logLevel > 1 && Array.isArray(matched) ) {
                    safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
                }
                xhrInstances.set(this, xhrDetails);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if ( xhrDetails === undefined ) { return innerResponse; }
            const responseLength = typeof innerResponse === 'string'
                ? innerResponse.length
                : undefined;
            if ( xhrDetails.lastResponseLength !== responseLength ) {
                xhrDetails.response = undefined;
                xhrDetails.lastResponseLength = responseLength;
            }
            if ( xhrDetails.response !== undefined ) {
                return xhrDetails.response;
            }
            let obj;
            if ( typeof innerResponse === 'object' ) {
                obj = innerResponse;
            } else if ( typeof innerResponse === 'string' ) {
                try { obj = safe.JSON_parse(innerResponse); } catch { }
            }
            if ( typeof obj !== 'object' || obj === null ) {
                return (xhrDetails.response = innerResponse);
            }
            const objAfter = jsonp.apply(obj);
            if ( objAfter === undefined ) {
                return (xhrDetails.response = innerResponse);
            }
            safe.uboLog(logPrefix, 'Edited');
            const outerResponse = typeof innerResponse === 'string'
                ? JSONPath.toJSON(objAfter, safe.JSON_stringify)
                : objAfter;
            return (xhrDetails.response = outerResponse);
        }
        get responseText() {
            const response = this.response;
            return typeof response !== 'string'
                ? super.responseText
                : response;
        }
    };
}

function jsonlEditFetchResponse(jsonq = '', ...args) {
    jsonlEditFetchResponseFn(false, jsonq, ...args);
}

function jsonlEditFetchResponseFn(trusted, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}jsonl-edit-fetch-response`,
        jsonq
    );
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const jsonExtract = extraArgs.jsonExtract
        ? new RegExp(extraArgs.jsonExtract)
        : /^(.*)$/;
    const logall = jsonq === '';
    proxyApplyFn('fetch', function(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if ( propNeedles.size !== 0 ) {
            const props = collateFetchArgumentsFn(...args);
            const matched = matchObjectPropertiesFn(propNeedles, props);
            if ( matched === undefined ) { return fetchPromise; }
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
            }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.text().then(textBefore => {
                if ( typeof textBefore !== 'string' ) { return textBefore; }
                if ( logall ) {
                    safe.uboLog(logPrefix, textBefore);
                    return responseBefore;
                }
                const textAfter = jsonlEditFn(jsonp, textBefore, jsonExtract);
                if ( textAfter === textBefore ) { return responseBefore; }
                safe.uboLog(logPrefix, 'Pruned');
                const responseAfter = new Response(textAfter, {
                    status: responseBefore.status,
                    statusText: responseBefore.statusText,
                    headers: responseBefore.headers,
                });
                Object.defineProperties(responseAfter, {
                    ok: { value: responseBefore.ok },
                    redirected: { value: responseBefore.redirected },
                    type: { value: responseBefore.type },
                    url: { value: responseBefore.url },
                });
                return responseAfter;
            }).catch(reason => {
                safe.uboErr(logPrefix, 'Error:', reason);
                return responseBefore;
            });
        }).catch(reason => {
            safe.uboErr(logPrefix, 'Error:', reason);
            return fetchPromise;
        });
    });
}

function jsonlEditFn(jsonp, text = '', jsonExtract) {
    const safe = safeSelf();
    const lineSeparator = /\r?\n/.exec(text)?.[0] || '\n';
    const linesBefore = text.split('\n');
    const linesAfter = [];
    for ( const lineBefore of linesBefore ) {
        const match = jsonExtract.exec(lineBefore);
        if ( match === null ) {
            linesAfter.push(lineBefore);
            continue;
        }
        const jsonBefore = match[1];
        let obj;
        try { obj = safe.JSON_parse(jsonBefore); } catch { }
        if ( typeof obj !== 'object' || obj === null ) {
            linesAfter.push(lineBefore);
            continue;
        }
        const objAfter = jsonp.apply(obj);
        if ( objAfter === undefined ) {
            linesAfter.push(lineBefore);
            continue;
        }
        const jsonAfter = safe.JSON_stringify(objAfter);
        const lineAfter = [
            lineBefore.slice(0, match.index),
            jsonAfter,
            lineBefore.slice(match.index + jsonBefore.length),
        ].join('');
        linesAfter.push(lineAfter);
    }
    return linesAfter.join(lineSeparator);
}

function jsonlEditXhrResponse(jsonq = '', ...args) {
    jsonlEditXhrResponseFn(false, jsonq, ...args);
}

function jsonlEditXhrResponseFn(trusted, jsonq = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(
        `${trusted ? 'trusted-' : ''}jsonl-edit-xhr-response`,
        jsonq
    );
    const xhrInstances = new WeakMap();
    const jsonp = JSONPath.create(jsonq);
    if ( jsonp.valid === false || jsonp.value !== undefined && trusted !== true ) {
        return safe.uboLog(logPrefix, 'Bad JSONPath query');
    }
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const jsonExtract = extraArgs.jsonExtract
        ? new RegExp(extraArgs.jsonExtract)
        : /^(.*)$/;
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const xhrDetails = { method, url };
            const matched = propNeedles.size === 0 ||
                matchObjectPropertiesFn(propNeedles, xhrDetails);
            if ( matched ) {
                if ( safe.logLevel > 1 && Array.isArray(matched) ) {
                    safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
                }
                xhrInstances.set(this, xhrDetails);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if ( xhrDetails === undefined ) {
                return innerResponse;
            }
            const responseLength = typeof innerResponse === 'string'
                ? innerResponse.length
                : undefined;
            if ( xhrDetails.lastResponseLength !== responseLength ) {
                xhrDetails.response = undefined;
                xhrDetails.lastResponseLength = responseLength;
            }
            if ( xhrDetails.response !== undefined ) {
                return xhrDetails.response;
            }
            if ( typeof innerResponse !== 'string' ) {
                return (xhrDetails.response = innerResponse);
            }
            const outerResponse = jsonlEditFn(jsonp, innerResponse, jsonExtract);
            if ( outerResponse !== innerResponse ) {
                safe.uboLog(logPrefix, 'Pruned');
            }
            return (xhrDetails.response = outerResponse);
        }
        get responseText() {
            const response = this.response;
            return typeof response !== 'string'
                ? super.responseText
                : response;
        }
    };
}

function jsonPrune(
    rawPrunePaths = '',
    rawNeedlePaths = '',
    stackNeedle = '',
    ...varargs
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune', rawPrunePaths, rawNeedlePaths, stackNeedle);
    const stackNeedleDetails = safe.initPattern(stackNeedle, { canNegate: true });
    const extraArgs = safe.parseVarargs(varargs);
    proxyApplyFn('JSON.parse', function(context) {
        const objBefore = context.reflect();
        if ( rawPrunePaths === '' ) {
            safe.uboLog(logPrefix, safe.JSON_stringify(objBefore, null, 2));
        }
        const objAfter = objectPruneFn(
            objBefore,
            rawPrunePaths,
            rawNeedlePaths,
            stackNeedleDetails,
            extraArgs
        );
        if ( objAfter === undefined ) { return objBefore; }
        safe.uboLog(logPrefix, 'Pruned');
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, `After pruning:\n${safe.JSON_stringify(objAfter, null, 2)}`);
        }
        return objAfter;
    });
}

function jsonPruneFetchResponse(
    rawPrunePaths = '',
    rawNeedlePaths = '',
    ...varargs
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune-fetch-response', rawPrunePaths, rawNeedlePaths);
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const stackNeedle = safe.initPattern(extraArgs.stackToMatch || '', { canNegate: true });
    const logall = rawPrunePaths === '';
    const applyHandler = function(target, thisArg, args) {
        const fetchPromise = Reflect.apply(target, thisArg, args);
        if ( propNeedles.size !== 0 ) {
            const props = collateFetchArgumentsFn(...args);
            const matched = matchObjectPropertiesFn(propNeedles, props);
            if ( matched === undefined ) { return fetchPromise; }
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
            }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.json().then(objBefore => {
                if ( typeof objBefore !== 'object' ) { return responseBefore; }
                if ( logall ) {
                    safe.uboLog(logPrefix, safe.JSON_stringify(objBefore, null, 2));
                    return responseBefore;
                }
                const objAfter = objectPruneFn(
                    objBefore,
                    rawPrunePaths,
                    rawNeedlePaths,
                    stackNeedle,
                    extraArgs
                );
                if ( typeof objAfter !== 'object' ) { return responseBefore; }
                safe.uboLog(logPrefix, 'Pruned');
                const responseAfter = Response.json(objAfter, {
                    status: responseBefore.status,
                    statusText: responseBefore.statusText,
                    headers: responseBefore.headers,
                });
                Object.defineProperties(responseAfter, {
                    ok: { value: responseBefore.ok },
                    redirected: { value: responseBefore.redirected },
                    type: { value: responseBefore.type },
                    url: { value: responseBefore.url },
                });
                return responseAfter;
            }).catch(reason => {
                safe.uboErr(logPrefix, 'Error:', reason);
                return responseBefore;
            });
        }).catch(reason => {
            safe.uboErr(logPrefix, 'Error:', reason);
            return fetchPromise;
        });
    };
    self.fetch = new Proxy(self.fetch, {
        apply: applyHandler
    });
}

function jsonPruneXhrResponse(
    rawPrunePaths = '',
    rawNeedlePaths = '',
    ...varargs
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune-xhr-response', rawPrunePaths, rawNeedlePaths);
    const xhrInstances = new WeakMap();
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const stackNeedle = safe.initPattern(extraArgs.stackToMatch || '', { canNegate: true });
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const xhrDetails = { method, url };
            let outcome = 'match';
            if ( propNeedles.size !== 0 ) {
                if ( matchObjectPropertiesFn(propNeedles, xhrDetails) === undefined ) {
                    outcome = 'nomatch';
                }
            }
            if ( outcome === 'match' ) {
                if ( safe.logLevel > 1 ) {
                    safe.uboLog(logPrefix, `Matched optional "propsToMatch", "${extraArgs.propsToMatch}"`);
                }
                xhrInstances.set(this, xhrDetails);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if ( xhrDetails === undefined ) {
                return innerResponse;
            }
            const responseLength = typeof innerResponse === 'string'
                ? innerResponse.length
                : undefined;
            if ( xhrDetails.lastResponseLength !== responseLength ) {
                xhrDetails.response = undefined;
                xhrDetails.lastResponseLength = responseLength;
            }
            if ( xhrDetails.response !== undefined ) {
                return xhrDetails.response;
            }
            let objBefore;
            if ( typeof innerResponse === 'object' ) {
                objBefore = innerResponse;
            } else if ( typeof innerResponse === 'string' ) {
                try {
                    objBefore = safe.JSON_parse(innerResponse);
                } catch {
                }
            }
            if ( typeof objBefore !== 'object' ) {
                return (xhrDetails.response = innerResponse);
            }
            const objAfter = objectPruneFn(
                objBefore,
                rawPrunePaths,
                rawNeedlePaths,
                stackNeedle,
                extraArgs
            );
            let outerResponse;
            if ( typeof objAfter === 'object' ) {
                outerResponse = typeof innerResponse === 'string'
                    ? safe.JSON_stringify(objAfter)
                    : objAfter;
                safe.uboLog(logPrefix, 'Pruned');
            } else {
                outerResponse = innerResponse;
            }
            return (xhrDetails.response = outerResponse);
        }
        get responseText() {
            const response = this.response;
            return typeof response !== 'string'
                ? super.responseText
                : response;
        }
    };
}

function m3uPrune(
    m3uPattern = '',
    urlPattern = ''
) {
    if ( typeof m3uPattern !== 'string' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('m3u-prune', m3uPattern, urlPattern);
    const toLog = [];
    const regexFromArg = arg => {
        if ( arg === '' ) { return /^/; }
        const match = /^\/(.+)\/([gms]*)$/.exec(arg);
        if ( match !== null ) {
            let flags = match[2] || '';
            if ( flags.includes('m') ) { flags += 's'; }
            return new RegExp(match[1], flags);
        }
        return new RegExp(
            arg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*?')
        );
    };
    const reM3u = regexFromArg(m3uPattern);
    const reUrl = regexFromArg(urlPattern);
    const pruneSpliceoutBlock = (lines, i) => {
        if ( lines[i].startsWith('#EXT-X-CUE:TYPE="SpliceOut"') === false ) {
            return false;
        }
        toLog.push(`\t${lines[i]}`);
        lines[i] = undefined; i += 1;
        if ( lines[i].startsWith('#EXT-X-ASSET:CAID') ) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if ( lines[i].startsWith('#EXT-X-SCTE35:') ) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if ( lines[i].startsWith('#EXT-X-CUE-IN') ) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if ( lines[i].startsWith('#EXT-X-SCTE35:') ) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        return true;
    };
    const pruneInfBlock = (lines, i) => {
        if ( lines[i].startsWith('#EXTINF') === false ) { return false; }
        if ( reM3u.test(lines[i+1]) === false ) { return false; }
        toLog.push('Discarding', `\t${lines[i]}, \t${lines[i+1]}`);
        lines[i] = lines[i+1] = undefined; i += 2;
        if ( lines[i].startsWith('#EXT-X-DISCONTINUITY') ) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        return true;
    };
    const pruner = text => {
        if ( (/^\s*#EXTM3U/.test(text)) === false ) { return text; }
        if ( m3uPattern === '' ) {
            safe.uboLog(` Content:\n${text}`);
            return text;
        }
        if ( reM3u.multiline ) {
            reM3u.lastIndex = 0;
            for (;;) {
                const match = reM3u.exec(text);
                if ( match === null ) { break; }
                let discard = match[0];
                let before = text.slice(0, match.index);
                if (
                    /^[\n\r]+/.test(discard) === false &&
                    /[\n\r]+$/.test(before) === false
                ) {
                    const startOfLine = /[^\n\r]+$/.exec(before);
                    if ( startOfLine !== null ) {
                        before = before.slice(0, startOfLine.index);
                        discard = startOfLine[0] + discard;
                    }
                }
                let after = text.slice(match.index + match[0].length);
                if (
                    /[\n\r]+$/.test(discard) === false &&
                    /^[\n\r]+/.test(after) === false
                ) {
                    const endOfLine = /^[^\n\r]+/.exec(after);
                    if ( endOfLine !== null ) {
                        after = after.slice(endOfLine.index);
                        discard += discard + endOfLine[0];
                    }
                }
                text = before.trim() + '\n' + after.trim();
                reM3u.lastIndex = before.length + 1;
                toLog.push('Discarding', ...safe.String_split.call(discard, /\n+/).map(s => `\t${s}`));
                if ( reM3u.global === false ) { break; }
            }
            return text;
        }
        const lines = safe.String_split.call(text, /\n\r|\n|\r/);
        for ( let i = 0; i < lines.length; i++ ) {
            if ( lines[i] === undefined ) { continue; }
            if ( pruneSpliceoutBlock(lines, i) ) { continue; }
            if ( pruneInfBlock(lines, i) ) { continue; }
        }
        return lines.filter(l => l !== undefined).join('\n');
    };
    const urlFromArg = arg => {
        if ( typeof arg === 'string' ) { return arg; }
        if ( arg instanceof Request ) { return arg.url; }
        return String(arg);
    };
    proxyApplyFn('fetch', async function fetch(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if ( reUrl.test(urlFromArg(args[0])) === false ) { return fetchPromise; }
        const responseBefore = await fetchPromise;
        const responseClone = responseBefore.clone();
        const textBefore = await responseClone.text();
        const textAfter = pruner(textBefore);
        if ( textAfter === textBefore ) { return responseBefore; }
        const responseAfter = new Response(textAfter, {
            status: responseBefore.status,
            statusText: responseBefore.statusText,
            headers: responseBefore.headers,
        });
        Object.defineProperties(responseAfter, {
            url: { value: responseBefore.url },
            type: { value: responseBefore.type },
        });
        if ( toLog.length !== 0 ) {
            toLog.unshift(logPrefix);
            safe.uboLog(toLog.join('\n'));
        }
        return responseAfter;
    });
    self.XMLHttpRequest.prototype.open = new Proxy(self.XMLHttpRequest.prototype.open, {
        apply: async (target, thisArg, args) => {
            if ( reUrl.test(urlFromArg(args[1])) === false ) {
                return Reflect.apply(target, thisArg, args);
            }
            thisArg.addEventListener('readystatechange', function() {
                if ( thisArg.readyState !== 4 ) { return; }
                const type = thisArg.responseType;
                if ( type !== '' && type !== 'text' ) { return; }
                const textin = thisArg.responseText;
                const textout = pruner(textin);
                if ( textout === textin ) { return; }
                Object.defineProperty(thisArg, 'response', { value: textout });
                Object.defineProperty(thisArg, 'responseText', { value: textout });
                if ( toLog.length !== 0 ) {
                    toLog.unshift(logPrefix);
                    safe.uboLog(toLog.join('\n'));
                }
            });
            return Reflect.apply(target, thisArg, args);
        }
    });
}

function matchesStackTraceFn(
    needleDetails,
    logLevel = ''
) {
    const safe = safeSelf();
    const exceptionToken = getExceptionTokenFn();
    const error = new safe.Error(exceptionToken);
    const docURL = new URL(self.location.href);
    docURL.hash = '';
    // Normalize stack trace
    const reLine = /(.*?@)?(\S+)(:\d+):\d+\)?$/;
    const lines = [];
    for ( let line of safe.String_split.call(error.stack, /[\n\r]+/) ) {
        if ( line.includes(exceptionToken) ) { continue; }
        line = line.trim();
        const match = safe.RegExp_exec.call(reLine, line);
        if ( match === null ) { continue; }
        let url = match[2];
        if ( url.startsWith('(') ) { url = url.slice(1); }
        if ( url === docURL.href ) {
            url = 'inlineScript';
        } else if ( url.startsWith('<anonymous>') ) {
            url = 'injectedScript';
        }
        let fn = match[1] !== undefined
            ? match[1].slice(0, -1)
            : line.slice(0, match.index).trim();
        if ( fn.startsWith('at') ) { fn = fn.slice(2).trim(); }
        let rowcol = match[3];
        lines.push(' ' + `${fn} ${url}${rowcol}:1`.trim());
    }
    lines[0] = `stackDepth:${lines.length-1}`;
    const stack = lines.join('\t');
    const r = needleDetails.matchAll !== true &&
        safe.testPattern(needleDetails, stack);
    if (
        logLevel === 'all' ||
        logLevel === 'match' && r ||
        logLevel === 'nomatch' && !r
    ) {
        safe.uboLog(stack.replace(/\t/g, '\n'));
    }
    return r;
}

function matchObjectPropertiesFn(propNeedles, ...objs) {
    const safe = safeSelf();
    const matched = [];
    for ( const obj of objs ) {
        if ( obj instanceof Object === false ) { continue; }
        for ( const [ prop, details ] of propNeedles ) {
            let value = obj[prop];
            if ( value === undefined ) { continue; }
            if ( typeof value !== 'string' ) {
                try { value = safe.JSON_stringify(value); }
                catch { }
                if ( typeof value !== 'string' ) { continue; }
            }
            if ( safe.testPattern(details, value) === false ) { return; }
            matched.push(`${prop}: ${value}`);
        }
    }
    return matched;
}

function modifyXhrResponseFn(
    propsToMatch = '',
    modifierFn = ''
) {
    if ( typeof propsToMatch !== 'string' ) { return; }
    const safe = safeSelf();
    if ( modifyXhrResponseFn.xhrInstances === undefined ) {
        modifyXhrResponseFn.xhrInstances = new WeakMap();
    }
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const NativeXMLHttpRequest = self.XMLHttpRequest;
    const TrappedXMLHttpRequest = class XMLHttpRequest extends NativeXMLHttpRequest {
        open(method, url, ...args) {
            const haystack = { method, url };
            if ( propsToMatch === '' ) {
                safe.uboLog(`modifyXhrResponseFn() / Called: ${safe.JSON_stringify(haystack, null, 2)}`);
            } else if ( matchObjectPropertiesFn(propNeedles, haystack) ) {
                modifyXhrResponseFn.xhrInstances.set(this, modifierFn);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const modifierFn = modifyXhrResponseFn.xhrInstances.get(this);
            return modifierFn
                ? modifierFn(this, super.response)
                : super.response;
        }
        get responseText() {
            const modifierFn = modifyXhrResponseFn.xhrInstances.get(this);
            return modifierFn
                ? modifierFn(this, super.responseText)
                : super.responseText;
        }
        get responseXML() {
            const modifierFn = modifyXhrResponseFn.xhrInstances.get(this);
            return modifierFn
                ? modifierFn(this, super.responseXML)
                : super.responseXML;
        }
    };
    proxyToStringFn(TrappedXMLHttpRequest.prototype.open, NativeXMLHttpRequest.prototype.open);
    proxyToStringFn(TrappedXMLHttpRequest, NativeXMLHttpRequest);
    self.XMLHttpRequest = TrappedXMLHttpRequest;
}

function mpegdashPrune(
    selector = '',
    propsToMatch = ''
) {
    if ( typeof selector !== 'string' ) { return; }
    if ( selector === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('mpegdash-prune', selector, propsToMatch);
    const queryAll = (xmlDoc, selector) => {
        if ( selector.startsWith('xpath:') === false ) {
            return Array.from(xmlDoc.querySelectorAll(selector));
        }
        const xpr = xmlDoc.evaluate(
            selector.slice(6),
            xmlDoc,
            null,
            XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE,
            null
        );
        const out = [];
        for ( let i = 0; i < xpr.snapshotLength; i++ ) {
            const node = xpr.snapshotItem(i);
            out.push(node);
        }
        return out;
    };
    const rePTparse = /^PT(\d+D)?(\d+H)?(\d+M)?([\d.]+S)?$/;
    const secondsPerDay = 24 * 60 * 60;
    const secondsPerHour = 60 * 60;
    const secondsPerMinute = 60;
    const secondsFromPT = pt => {
        const match = rePTparse.exec(pt);
        if ( match === null ) { return; }
        let seconds = 0;
        if ( match[1] ) {
            const d = parseFloat(match[1].slice(0, -1));
            if ( isNaN(d) ) { return; }
            seconds += d * secondsPerDay;
        }
        if ( match[2] ) {
            const h = parseFloat(match[2].slice(0, -1));
            if ( isNaN(h) ) { return; }
            seconds += h * secondsPerHour;
        }
        if ( match[3] ) {
            const m = parseFloat(match[3].slice(0, -1));
            if ( isNaN(m) ) { return; }
            seconds += m * secondsPerMinute;
        }
        if ( match[4] ) {
            const s = parseFloat(match[4].slice(0, -1));
            if ( isNaN(s) ) { return; }
            seconds += s;
        }
        return seconds;
    };
    const ptFromSeconds = seconds => {
        const parts = [ 'PT' ];
        const d = Math.floor(seconds / secondsPerDay);
        if ( d ) {
            parts.push(`${d}D`);
            seconds -= d * secondsPerDay;
        }
        const h = Math.floor(seconds / secondsPerHour);
        if ( h ) {
            parts.push(`${h}H`);
            seconds -= h * secondsPerHour;
        }
        const m = Math.floor(seconds / secondsPerMinute);
        if ( m ) {
            parts.push(`${m}M`);
            seconds -= m * secondsPerMinute;
        }
        parts.push(`${seconds}S`);
        return parts.join('');
    };
    const fixTimeAttributes = xmlDoc => {
        try {
            const periods = queryAll(xmlDoc, 'MPD > Period');
            if ( periods.length === 0 ) { return; }
            let seconds = 0;
            for ( const period of periods ) {
                const startAttrBefore = period.getAttribute('start');
                const durAttr = period.getAttribute('duration');
                if ( startAttrBefore === null || durAttr === null ) { continue; }
                const startAttrAfter = ptFromSeconds(seconds);
                period.setAttribute('start', startAttrAfter);
                if ( period.hasAttribute('id') ) {
                    const idAttr = period.getAttribute('id');
                    period.setAttribute('id', idAttr.replace(startAttrBefore, startAttrAfter));
                }
                seconds += secondsFromPT(durAttr);
            }
            const mpds = queryAll(xmlDoc, 'MPD[mediaPresentationDuration]');
            if ( mpds.length !== 1 ) { return; }
            mpds[0].setAttribute('mediaPresentationDuration', ptFromSeconds(seconds));
        } catch {
        }
    };
    const pruneFromDoc = xmlDoc => {
        try {
            if ( selector === '' ) {
                const serializer = new XMLSerializer();
                safe.uboLog(logPrefix, `Document is\n\t${serializer.serializeToString(xmlDoc)}`);
            }
            const items = queryAll(xmlDoc, selector);
            if ( items.length === 0 ) { return xmlDoc; }
            safe.uboLog(logPrefix, `Patching ${items.length} items`);
            for ( const item of items ) {
                if ( item.nodeType !== 1 ) { continue; }
                item.setAttribute('duration', 'PT0S');
            }
            fixTimeAttributes(xmlDoc);
        } catch(ex) {
            safe.uboErr(logPrefix, `Error: ${ex}`);
        }
        return xmlDoc;
    };
    const pruneFromText = text => {
        if ( (/^\s*</.test(text) && />\s*$/.test(text)) === false ) {
            return text;
        }
        try {
            const xmlParser = new DOMParser();
            const xmlDoc = xmlParser.parseFromString(text, 'text/xml');
            pruneFromDoc(xmlDoc);
            const serializer = new XMLSerializer();
            text = serializer.serializeToString(xmlDoc);
        } catch {
        }
        return text;
    };
    modifyXhrResponseFn(propsToMatch, (xhr, before) => {
        if ( before instanceof XMLDocument ) {
            return pruneFromDoc(before);
        }
        if ( typeof before === 'string' ) {
            return pruneFromText(before);
        }
        return before;
    });
}

function noEvalIf(
    needle = ''
) {
    if ( typeof needle !== 'string' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('noeval-if', needle);
    const reNeedle = safe.patternToRegex(needle);
    proxyApplyFn('eval', function(context) {
        const { callArgs } = context;
        const a = String(callArgs[0]);
        if ( needle !== '' && reNeedle.test(a) ) {
            safe.uboLog(logPrefix, 'Prevented:\n', a);
            return;
        }
        if ( needle === '' || safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, 'Not prevented:\n', a);
        }
        return context.reflect();
    });
}

function noWebrtc() {
    var rtcName = window.RTCPeerConnection ? 'RTCPeerConnection' : (
        window.webkitRTCPeerConnection ? 'webkitRTCPeerConnection' : ''
    );
    if ( rtcName === '' ) { return; }
    var log = console.log.bind(console);
    var pc = function(cfg) {
        log('Document tried to create an RTCPeerConnection: %o', cfg);
    };
    const noop = function() {
    };
    pc.prototype = {
        close: noop,
        createDataChannel: noop,
        createOffer: noop,
        setRemoteDescription: noop,
        toString: function() {
            return '[object RTCPeerConnection]';
        }
    };
    var z = window[rtcName];
    window[rtcName] = pc.bind(window);
    if ( z.prototype ) {
        z.prototype.createDataChannel = function() {
            return {
                close: function() {},
                send: function() {}
            };
        }.bind(null);
    }
}

function noWindowOpenIf(
    pattern = '',
    delay = '',
    decoy = ''
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('no-window-open-if', pattern, delay, decoy);
    const targetMatchResult = pattern.startsWith('!') === false;
    if ( targetMatchResult === false ) {
        pattern = pattern.slice(1);
    }
    const rePattern = safe.patternToRegex(pattern);
    const autoRemoveAfter = (parseFloat(delay) || 0) * 1000;
    const setTimeout = self.setTimeout;
    const createDecoy = function(tag, urlProp, url) {
        const decoyElem = document.createElement(tag);
        decoyElem[urlProp] = url;
        decoyElem.style.setProperty('height','1px', 'important');
        decoyElem.style.setProperty('position','fixed', 'important');
        decoyElem.style.setProperty('top','-1px', 'important');
        decoyElem.style.setProperty('width','1px', 'important');
        document.body.appendChild(decoyElem);
        setTimeout(( ) => { decoyElem.remove(); }, autoRemoveAfter);
        return decoyElem;
    };
    const noopFunc = function(){};
    proxyApplyFn('open', function open(context) {
        if ( pattern === 'debug' && safe.logLevel !== 0 ) {
            debugger; // eslint-disable-line no-debugger
            return context.reflect();
        }
        const { callArgs } = context;
        const haystack = callArgs.join(' ');
        if ( rePattern.test(haystack) !== targetMatchResult ) {
            if ( safe.logLevel > 1 ) {
                safe.uboLog(logPrefix, `Allowed (${callArgs.join(', ')})`);
            }
            return context.reflect();
        }
        safe.uboLog(logPrefix, `Prevented (${callArgs.join(', ')})`);
        if ( delay === '' ) { return null; }
        if ( decoy === 'blank' ) {
            callArgs[0] = 'about:blank';
            const r = context.reflect();
            setTimeout(( ) => { r.close(); }, autoRemoveAfter);
            return r;
        }
        const decoyElem = decoy === 'obj'
            ? createDecoy('object', 'data', ...callArgs)
            : createDecoy('iframe', 'src', ...callArgs);
        let popup = decoyElem.contentWindow;
        if ( typeof popup === 'object' && popup !== null ) {
            Object.defineProperty(popup, 'closed', { value: false });
        } else {
            popup = new Proxy(self, {
                get: function(target, prop, ...args) {
                    if ( prop === 'closed' ) { return false; }
                    const r = Reflect.get(target, prop, ...args);
                    if ( typeof r === 'function' ) { return noopFunc; }
                    return r;
                },
                set: function(...args) {
                    return Reflect.set(...args);
                },
            });
        }
        if ( safe.logLevel !== 0 ) {
            popup = new Proxy(popup, {
                get: function(target, prop, ...args) {
                    const r = Reflect.get(target, prop, ...args);
                    safe.uboLog(logPrefix, `popup / get ${prop} === ${r}`);
                    if ( typeof r === 'function' ) {
                        return (...args) => { return r.call(target, ...args); };
                    }
                    return r;
                },
                set: function(target, prop, value, ...args) {
                    safe.uboLog(logPrefix, `popup / set ${prop} = ${value}`);
                    return Reflect.set(target, prop, value, ...args);
                },
            });
        }
        return popup;
    });
}

function objectFindOwnerFn(
    root,
    path,
    prune = false
) {
    const safe = safeSelf();
    let owner = root;
    let chain = path;
    for (;;) {
        if ( typeof owner !== 'object' || owner === null  ) { return false; }
        const pos = chain.indexOf('.');
        if ( pos === -1 ) {
            if ( prune === false ) {
                return safe.Object_hasOwn(owner, chain);
            }
            let modified = false;
            if ( chain === '*' ) {
                for ( const key in owner ) {
                    if ( safe.Object_hasOwn(owner, key) === false ) { continue; }
                    delete owner[key];
                    modified = true;
                }
            } else if ( safe.Object_hasOwn(owner, chain) ) {
                delete owner[chain];
                modified = true;
            }
            return modified;
        }
        const prop = chain.slice(0, pos);
        const next = chain.slice(pos + 1);
        let found = false;
        if ( prop === '[-]' && Array.isArray(owner) ) {
            let i = owner.length;
            while ( i-- ) {
                if ( objectFindOwnerFn(owner[i], next) === false ) { continue; }
                owner.splice(i, 1);
                found = true;
            }
            return found;
        }
        if ( prop === '{-}' && owner instanceof Object ) {
            for ( const key of Object.keys(owner) ) {
                if ( objectFindOwnerFn(owner[key], next) === false ) { continue; }
                delete owner[key];
                found = true;
            }
            return found;
        }
        if (
            prop === '[]' && Array.isArray(owner) ||
            prop === '{}' && owner instanceof Object ||
            prop === '*' && owner instanceof Object
        ) {
            for ( const key of Object.keys(owner) ) {
                if (objectFindOwnerFn(owner[key], next, prune) === false ) { continue; }
                found = true;
            }
            return found;
        }
        if ( safe.Object_hasOwn(owner, prop) === false ) { return false; }
        owner = owner[prop];
        chain = chain.slice(pos + 1);
    }
}

function objectPruneFn(
    obj,
    rawPrunePaths,
    rawNeedlePaths,
    stackNeedleDetails = { matchAll: true },
    extraArgs = {}
) {
    if ( typeof rawPrunePaths !== 'string' ) { return; }
    const safe = safeSelf();
    const prunePaths = rawPrunePaths !== ''
        ? safe.String_split.call(rawPrunePaths, / +/)
        : [];
    const needlePaths = prunePaths.length !== 0 && rawNeedlePaths !== ''
        ? safe.String_split.call(rawNeedlePaths, / +/)
        : [];
    if ( stackNeedleDetails.matchAll !== true ) {
        if ( matchesStackTraceFn(stackNeedleDetails, extraArgs.logstack) === false ) {
            return;
        }
    }
    if ( objectPruneFn.mustProcess === undefined ) {
        objectPruneFn.mustProcess = (root, needlePaths) => {
            for ( const needlePath of needlePaths ) {
                if ( objectFindOwnerFn(root, needlePath) === false ) {
                    return false;
                }
            }
            return true;
        };
    }
    if ( prunePaths.length === 0 ) { return; }
    let outcome = 'nomatch';
    if ( objectPruneFn.mustProcess(obj, needlePaths) ) {
        for ( const path of prunePaths ) {
            if ( objectFindOwnerFn(obj, path, true) ) {
                outcome = 'match';
            }
        }
    }
    if ( outcome === 'match' ) { return obj; }
}

function offIdleFn(id) {
    if ( self.requestIdleCallback ) {
        return self.cancelIdleCallback(id);
    }
    return self.cancelAnimationFrame(id);
}

function onIdleFn(fn, options) {
    if ( self.requestIdleCallback ) {
        return self.requestIdleCallback(fn, options);
    }
    return self.requestAnimationFrame(fn);
}

function parsePropertiesToMatchFn(propsToMatch, implicit = '') {
    const safe = safeSelf();
    const needles = new Map();
    if ( propsToMatch === undefined || propsToMatch === '' ) { return needles; }
    const options = { canNegate: true };
    for ( const needle of safe.String_split.call(propsToMatch, /\s+/) ) {
        let [ prop, pattern ] = safe.String_split.call(needle, ':');
        if ( prop === '' ) { continue; }
        if ( pattern !== undefined && /[^$\w -]/.test(prop) ) {
            prop = `${prop}:${pattern}`;
            pattern = undefined;
        }
        if ( pattern !== undefined ) {
            needles.set(prop, safe.initPattern(pattern, options));
        } else if ( implicit !== '' ) {
            needles.set(implicit, safe.initPattern(prop, options));
        }
    }
    return needles;
}

function parseReplaceFn(s) {
    if ( s.charCodeAt(0) !== 0x2F /* / */ ) { return; }
    const parser = new ArglistParser('/');
    parser.nextArg(s, 1);
    let pattern = s.slice(parser.argBeg, parser.argEnd);
    if ( parser.transform ) {
        pattern = parser.normalizeArg(pattern);
    }
    if ( pattern === '' ) { return; }
    parser.nextArg(s, parser.separatorEnd);
    let replacement = s.slice(parser.argBeg, parser.argEnd);
    if ( parser.separatorEnd === parser.separatorBeg ) { return; }
    if ( parser.transform ) {
        replacement = parser.normalizeArg(replacement);
    }
    const flags = s.slice(parser.separatorEnd);
    try {
        return { re: new RegExp(pattern, flags), replacement };
    } catch {
    }
}

function preventAddEventListener(
    type = '',
    pattern = '',
    ...varargs
) {
    const safe = safeSelf();
    const extraArgs = safe.parseVarargs(varargs);
    const logPrefix = safe.makeLogPrefix('prevent-addEventListener', type, pattern);
    const reType = safe.patternToRegex(type, undefined, true);
    const rePattern = safe.patternToRegex(pattern);
    const targetSelector = extraArgs.elements || undefined;
    const elementMatches = elem => {
        if ( targetSelector === 'window' ) { return elem === window; }
        if ( targetSelector === 'document' ) { return elem === document; }
        if ( elem && elem.matches && elem.matches(targetSelector) ) { return true; }
        const elems = Array.from(document.querySelectorAll(targetSelector));
        return elems.includes(elem);
    };
    const elementDetails = elem => {
        if ( elem instanceof Window ) { return 'window'; }
        if ( elem instanceof Document ) { return 'document'; }
        if ( elem instanceof Element === false ) { return '?'; }
        const parts = [];
        // https://github.com/uBlockOrigin/uAssets/discussions/17907#discussioncomment-9871079
        const id = String(elem.id);
        if ( id !== '' ) { parts.push(`#${CSS.escape(id)}`); }
        for ( let i = 0; i < elem.classList.length; i++ ) {
            parts.push(`.${CSS.escape(elem.classList.item(i))}`);
        }
        for ( let i = 0; i < elem.attributes.length; i++ ) {
            const attr = elem.attributes.item(i);
            if ( attr.name === 'id' ) { continue; }
            if ( attr.name === 'class' ) { continue; }
            parts.push(`[${CSS.escape(attr.name)}="${attr.value}"]`);
        }
        return parts.join('');
    };
    const shouldPrevent = (thisArg, type, handler) => {
        const matchesType = safe.RegExp_test(reType, type);
        const matchesHandler = safe.RegExp_test(rePattern, handler);
        const matchesEither = matchesType || matchesHandler;
        const matchesBoth = matchesType && matchesHandler;
        if ( safe.logLevel > 1 && matchesEither ) {
            debugger; // eslint-disable-line no-debugger
        }
        if ( matchesBoth && targetSelector !== undefined ) {
            if ( elementMatches(thisArg) === false ) { return false; }
        }
        return matchesBoth;
    };
    const proxyFn = function(context) {
        const { callArgs, thisArg } = context;
        let t, h;
        try {
            t = String(callArgs[0]);
            if ( typeof callArgs[1] === 'function' ) {
                h = String(safe.Function_toString(callArgs[1]));
            } else if ( typeof callArgs[1] === 'object' && callArgs[1] !== null ) {
                if ( typeof callArgs[1].handleEvent === 'function' ) {
                    h = String(safe.Function_toString(callArgs[1].handleEvent));
                }
            } else {
                h = String(callArgs[1]);
            }
        } catch {
        }
        if ( type === '' && pattern === '' ) {
            safe.uboLog(logPrefix, `Called: ${t}\n${h}\n${elementDetails(thisArg)}`);
        } else if ( shouldPrevent(thisArg, t, h) ) {
            return safe.uboLog(logPrefix, `Prevented: ${t}\n${h}\n${elementDetails(thisArg)}`);
        }
        return context.reflect();
    };
    const protect = owner => {
        const { addEventListener } = owner;
        Object.defineProperty(owner, 'addEventListener', {
            set() { },
            get() { return addEventListener; }
        });
    };
    runAt(( ) => {
        proxyApplyFn('EventTarget.prototype.addEventListener', proxyFn);
        if ( extraArgs.protect ) { protect(EventTarget.prototype); }
        if ( Object.hasOwn(document, 'addEventListener') ) {
            proxyApplyFn('document.addEventListener', proxyFn);
            if ( extraArgs.protect ) { protect(document); }
        }
        if ( Object.hasOwn(window, 'addEventListener') ) {
            proxyApplyFn('window.addEventListener', proxyFn);
            if ( extraArgs.protect ) { protect(window); }
        }
    }, extraArgs.runAt);
}

function preventBab() {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-bab');
    const signatures = [
        [ 'blockadblock' ],
        [ 'babasbm' ],
        [ /getItem\('babn'\)/ ],
        [
            'getElementById',
            'String.fromCharCode',
            'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
            'charAt',
            'DOMContentLoaded',
            'AdBlock',
            'addEventListener',
            'doScroll',
            'fromCharCode',
            '<<2|r>>4',
            'sessionStorage',
            'clientWidth',
            'localStorage',
            'Math',
            'random',
        ],
    ];
    const check = function(s) {
        if ( typeof s !== 'string' ) { return false; }
        for ( const tokens of signatures ) {
            let match = 0;
            for ( const token of tokens ) {
                const hit = token instanceof RegExp
                    ? token.test(s)
                    : s.includes(token);
                if ( hit ) { match += 1; }
            }
            if ( (match / tokens.length) >= 0.8 ) { return true; }
        }
        return false;
    };
    proxyApplyFn('eval', function(context) {
        const a = context.callArgs[0];
        if ( !check(a) ) {
            return context.reflect();
        }
        safe.uboLog(logPrefix, 'Prevented');
        if ( document.body ) {
            document.body.style.removeProperty('visibility');
        }
        const el = document.getElementById('babasbmsgx');
        if ( el ) {
            el.parentNode.removeChild(el);
        }
    });
    proxyApplyFn('setTimeout', function(context) {
        const { callArgs } = context;
        const a = callArgs[0];
        if ( typeof a === 'string'  && /\.bab_elementid.$/.test(a) ) {
            callArgs[0] = ( ) => { };
            safe.uboLog(logPrefix, 'Prevented');
        }
        return context.reflect();
    });
}

function preventCanvas(
    contextType = ''
) {
    const safe = safeSelf();
    const pattern = safe.initPattern(contextType, { canNegate: true });
    const proto = globalThis.HTMLCanvasElement.prototype;
    proto.getContext = new Proxy(proto.getContext, {
        apply(target, thisArg, args) {
            if ( safe.testPattern(pattern, args[0]) ) { return null; }
            return Reflect.apply(target, thisArg, args);
        }
    });
}

function preventClipboardWrite(matches = '', ...varargs) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-clipboard-write');
    const pattern = safe.initPattern(matches);
    const extraArgs = safe.parseVarargs(varargs);
    const excludePattern = extraArgs.excludeMatches &&
        safe.initPattern(extraArgs.excludeMatches);
    const htmlTemplate = [
        '<div style="background-color:beige;color:black;border:1px solid black;color-scheme:light;display:flex;font-family:sans-serif;font-size:medium;margin:0;position:fixed;top:0;white-space:pre-wrap;width:100%;z-index:2147483647">',
            '<span style="flex-grow:1;padding:0.5em 0 0.5em 0.5em;">${warning}</span>\n',
            '<button style="background-color:#8880;border:0;font-size:24px;padding:0.5em;">×</button>',
        '</div>',
    ].join('');
    const domAlert = clipboardText => {
        const doc = document;
        const domAlert = extraArgs.domAlert.replace(/\\n/g, '\n');
        let html;
        if ( domAlert.includes('${text}') ) {
            const code = doc.createElement('code');
            const styles = [
                'background-color: #ddc',
                'color: inherit',
                'display: inline-block',
                'font-family: monospace',
                'font-size: 100%',
                'max-height: 8em',
                'overflow: auto',
                'padding: 0.25em',
                'user-select: all',
                'width: 100%;',
                'word-break: break-all'
            ];
            if ( Boolean(extraArgs.selectable ?? true) === false ) {
                styles.push('user-select: none');
            }
            code.style = styles.join(';');
            code.textContent = clipboardText;
            html = htmlTemplate.replace('${warning}',
                domAlert.replace('${text}', code.outerHTML)
            );
        } else {
            html = htmlTemplate.replace('${warning}', domAlert);
        }
        if ( currentAlert ) { currentAlert.remove(); }
        const domParser = new DOMParser();
        const fragment = domParser.parseFromString(html, 'text/html');
        currentAlert = fragment.querySelector('div');
        const button = currentAlert.querySelector('button');
        button.addEventListener('click', ( ) => {
            if ( currentAlert === null ) { return; }
            currentAlert.remove();
            currentAlert = null;
        });
        currentAlert.setAttribute('popover', 'manual');
        doc.documentElement.append(currentAlert);
        if ( typeof currentAlert.showPopover === 'function' ) {
            currentAlert.showPopover();
        }
    };
    let currentAlert = null;
    const prevent = text => {
        if ( typeof text !== 'string' ) { return; }
        text = text.trim();
        if ( safe.testPattern(pattern, text) !== true ) { return; }
        if ( extraArgs.excludeMatches ) {
            if ( safe.testPattern(excludePattern, text) ) { return; }
        }
        if ( extraArgs.domAlert ) {
            domAlert(text);
        }
        safe.uboLog(logPrefix, 'Prevented:\n\t', text);
        return true;
    };
    const installTraps = ( ) => {
        proxyApplyFn('navigator.clipboard.writeText', async function(context) {
            const text = `${context.callArgs[0]}`;
            if ( prevent(text) ) { return; }
            return context.reflect();
        }, { skipToString: true });
        proxyApplyFn('document.execCommand', function(context) {
            const { callArgs } = context;
            if ( callArgs[0] === 'copy' || callArgs[0] === 'cut' ) {
                const text = document.getSelection()?.toString();
                if ( prevent(text) ) { return true; }
            }
            return context.reflect();
        }, { skipToString: true });
    };
    runAt(( ) => {
        self.document.addEventListener('mousemove', installTraps, {
            once: true,
            capture: true,
        });
    }, 'interactive')
}

function preventFetch(...args) {
    preventFetchFn(false, ...args);
}

function preventFetchFn(
    trusted = false,
    propsToMatch = '',
    responseBody = '',
    responseType = '',
    ...varargs
) {
    const safe = safeSelf();
    const setTimeout = self.setTimeout;
    const scriptletName = `${trusted ? 'trusted-' : ''}prevent-fetch`;
    const logPrefix = safe.makeLogPrefix(
        scriptletName,
        propsToMatch,
        responseBody,
        responseType
    );
    const extraArgs = safe.parseVarargs(varargs);
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const validResponseProps = {
        ok: [ false, true ],
        status: [ 403 ],
        statusText: [ '', 'Not Found' ],
        type: [ 'basic', 'cors', 'default', 'error', 'opaque' ],
    };
    const responseProps = {
        statusText: { value: 'OK' },
    };
    const responseHeaders = {};
    if ( /^\{.*\}$/.test(responseType) ) {
        try {
            Object.entries(JSON.parse(responseType)).forEach(([ p, v ]) => {
                if ( p === 'headers' && trusted ) {
                    Object.assign(responseHeaders, v);
                    return;
                }
                if ( validResponseProps[p] === undefined ) { return; }
                if ( validResponseProps[p].includes(v) === false ) { return; }
                responseProps[p] = { value: v };
            });
        }
        catch { }
    } else if ( responseType !== '' ) {
        if ( validResponseProps.type.includes(responseType) ) {
            responseProps.type = { value: responseType };
        }
    }
    proxyApplyFn('fetch', function fetch(context) {
        const { callArgs } = context;
        const details = collateFetchArgumentsFn(...callArgs);
        if ( safe.logLevel > 1 || propsToMatch === '' && responseBody === '' ) {
            const out = Array.from(Object.entries(details)).map(a => `${a[0]}:${a[1]}`);
            safe.uboLog(logPrefix, `Called: ${out.join('\n')}`);
        }
        if ( propsToMatch === '' && responseBody === '' ) {
            return context.reflect();
        }
        const matched = matchObjectPropertiesFn(propNeedles, details);
        if ( matched === undefined || matched.length === 0 ) {
            return context.reflect();
        }
        return Promise.resolve(generateContentFn(trusted, responseBody)).then(text => {
            safe.uboLog(logPrefix, `Prevented with response "${text}"`);
            const headers = Object.assign({}, responseHeaders);
            if ( headers['content-length'] === undefined ) {
                headers['content-length'] = text.length;
            }
            const response = new Response(text, { headers });
            const props = Object.assign(
                { url: { value: details.url } },
                responseProps
            );
            safe.Object_defineProperties(response, props);
            if ( extraArgs.throttle ) {
                return new Promise(resolve => {
                    setTimeout(( ) => { resolve(response); }, extraArgs.throttle);
                });
            }
            return response;
        });
    });
}

function preventInnerHTML(
    selector = '',
    pattern = ''
) {
    freezeElementProperty('innerHTML', selector, pattern);
}

function preventRequestAnimationFrame(
    needleRaw = ''
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-requestAnimationFrame', needleRaw);
    const needleNot = needleRaw.charAt(0) === '!';
    const reNeedle = safe.patternToRegex(needleNot ? needleRaw.slice(1) : needleRaw);
    proxyApplyFn('requestAnimationFrame', function(context) {
        const { callArgs } = context;
        const a = callArgs[0] instanceof Function
            ? safe.String(safe.Function_toString(callArgs[0]))
            : safe.String(callArgs[0]);
        if ( needleRaw === '' ) {
            safe.uboLog(logPrefix, `Called:\n${a}`);
        } else if ( reNeedle.test(a) !== needleNot ) {
            callArgs[0] = function(){};
            safe.uboLog(logPrefix, `Prevented:\n${a}`);
        }
        return context.reflect();
    });
}

function preventSetInterval(
    needleRaw = '',
    delayRaw = ''
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-setInterval', needleRaw, delayRaw);
    const needleNot = needleRaw.charAt(0) === '!';
    const reNeedle = safe.patternToRegex(needleNot ? needleRaw.slice(1) : needleRaw);
    const range = new RangeParser(delayRaw);
    proxyApplyFn('setInterval', function(context) {
        const { callArgs } = context;
        const a = callArgs[0] instanceof Function
            ? safe.String(safe.Function_toString(callArgs[0]))
            : safe.String(callArgs[0]);
        const b = callArgs[1];
        if ( needleRaw === '' && range.unbound() ) {
            safe.uboLog(logPrefix, `Called:\n${a}\n${b}`);
            return context.reflect();
        }
        if ( reNeedle.test(a) !== needleNot && range.test(b) ) {
            callArgs[0] = function(){};
            safe.uboLog(logPrefix, `Prevented:\n${a}\n${b}`);
        }
        return context.reflect();
    });
}

function preventSetTimeout(
    needleRaw = '',
    delayRaw = ''
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-setTimeout', needleRaw, delayRaw);
    const needleNot = needleRaw.charAt(0) === '!';
    const reNeedle = safe.patternToRegex(needleNot ? needleRaw.slice(1) : needleRaw);
    const range = new RangeParser(delayRaw);
    proxyApplyFn('setTimeout', function(context) {
        const { callArgs } = context;
        const a = callArgs[0] instanceof Function
            ? safe.String(safe.Function_toString(callArgs[0]))
            : safe.String(callArgs[0]);
        const b = callArgs[1];
        if ( needleRaw === '' && range.unbound() ) {
            safe.uboLog(logPrefix, `Called:\n${a}\n${b}`);
            return context.reflect();
        }
        if ( reNeedle.test(a) !== needleNot && range.test(b) ) {
            callArgs[0] = function(){};
            safe.uboLog(logPrefix, `Prevented:\n${a}\n${b}`);
        }
        return context.reflect();
    });
}

function preventXhr(...args) {
    preventXhrFn(false, ...args);
}

function preventXhrFn(
    trusted = false,
    propsToMatch = '',
    directive = ''
) {
    if ( typeof propsToMatch !== 'string' ) { return; }
    const safe = safeSelf();
    const scriptletName = trusted ? 'trusted-prevent-xhr' : 'prevent-xhr';
    const logPrefix = safe.makeLogPrefix(scriptletName, propsToMatch, directive);
    const xhrInstances = new WeakMap();
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const warOrigin = scriptletGlobals.warOrigin;
    const safeDispatchEvent = (xhr, type) => {
        try {
            xhr.dispatchEvent(new Event(type));
        } catch {
        }
    };
    proxyApplyFn('XMLHttpRequest.prototype.open', function(context) {
        const { thisArg, callArgs } = context;
        xhrInstances.delete(thisArg);
        const [ method, url, ...args ] = callArgs;
        if ( warOrigin !== undefined && url.startsWith(warOrigin) ) {
            return context.reflect();
        }
        const haystack = { method, url };
        if ( propsToMatch === '' && directive === '' ) {
            safe.uboLog(logPrefix, `Called: ${safe.JSON_stringify(haystack, null, 2)}`);
            return context.reflect();
        }
        if ( matchObjectPropertiesFn(propNeedles, haystack) ) {
            const xhrDetails = Object.assign(haystack, {
                xhr: thisArg,
                defer: args.length === 0 || !!args[0],
                directive,
                headers: {
                    'date': '',
                    'content-type': '',
                    'content-length': '',
                },
                url: haystack.url,
                props: {
                    response: { value: '' },
                    responseText: { value: '' },
                    responseXML: { value: null },
                },
            });
            xhrInstances.set(thisArg, xhrDetails);
        }
        return context.reflect();
    });
    proxyApplyFn('XMLHttpRequest.prototype.send', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if ( xhrDetails === undefined ) {
            return context.reflect();
        }
        xhrDetails.headers['date'] = (new Date()).toUTCString();
        let xhrText = '';
        switch ( thisArg.responseType ) {
        case 'arraybuffer':
            xhrDetails.props.response.value = new ArrayBuffer(0);
            xhrDetails.headers['content-type'] = 'application/octet-stream';
            break;
        case 'blob':
            xhrDetails.props.response.value = new Blob([]);
            xhrDetails.headers['content-type'] = 'application/octet-stream';
            break;
        case 'document': {
            const parser = new DOMParser();
            const doc = parser.parseFromString('', 'text/html');
            xhrDetails.props.response.value = doc;
            xhrDetails.props.responseXML.value = doc;
            xhrDetails.headers['content-type'] = 'text/html';
            break;
        }
        case 'json':
            xhrDetails.props.response.value = {};
            xhrDetails.props.responseText.value = '{}';
            xhrDetails.headers['content-type'] = 'application/json';
            break;
        default: {
            if ( directive === '' ) { break; }
            xhrText = generateContentFn(trusted, xhrDetails.directive);
            if ( xhrText instanceof Promise ) {
                xhrText = xhrText.then(text => {
                    xhrDetails.props.response.value = text;
                    xhrDetails.props.responseText.value = text;
                });
            } else {
                xhrDetails.props.response.value = xhrText;
                xhrDetails.props.responseText.value = xhrText;
            }
            xhrDetails.headers['content-type'] = 'text/plain';
            break;
        }
        }
        if ( xhrDetails.defer === false ) {
            xhrDetails.headers['content-length'] = `${xhrDetails.props.response.value}`.length;
            Object.defineProperties(xhrDetails.xhr, {
                readyState: { value: 4 },
                responseURL: { value: xhrDetails.url },
                status: { value: 200 },
                statusText: { value: 'OK' },
            });
            Object.defineProperties(xhrDetails.xhr, xhrDetails.props);
            return;
        }
        Promise.resolve(xhrText).then(( ) => xhrDetails).then(details => {
            Object.defineProperties(details.xhr, {
                readyState: { value: 1, configurable: true },
                responseURL: { value: xhrDetails.url },
            });
            safeDispatchEvent(details.xhr, 'readystatechange');
            return details;
        }).then(details => {
            xhrDetails.headers['content-length'] = `${details.props.response.value}`.length;
            Object.defineProperties(details.xhr, {
                readyState: { value: 2, configurable: true },
                status: { value: 200 },
                statusText: { value: 'OK' },
            });
            safeDispatchEvent(details.xhr, 'readystatechange');
            return details;
        }).then(details => {
            Object.defineProperties(details.xhr, {
                readyState: { value: 3, configurable: true },
            });
            Object.defineProperties(details.xhr, details.props);
            safeDispatchEvent(details.xhr, 'readystatechange');
            return details;
        }).then(details => {
            Object.defineProperties(details.xhr, {
                readyState: { value: 4 },
            });
            safeDispatchEvent(details.xhr, 'readystatechange');
            safeDispatchEvent(details.xhr, 'load');
            safeDispatchEvent(details.xhr, 'loadend');
            safe.uboLog(logPrefix, `Prevented with response:\n${details.xhr.response}`);
        });
    });
    proxyApplyFn('XMLHttpRequest.prototype.getResponseHeader', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if ( xhrDetails === undefined || thisArg.readyState < thisArg.HEADERS_RECEIVED ) {
            return context.reflect();
        }
        const headerName = `${context.callArgs[0]}`;
        const value = xhrDetails.headers[headerName.toLowerCase()];
        if ( value !== undefined && value !== '' ) { return value; }
        return null;
    });
    proxyApplyFn('XMLHttpRequest.prototype.getAllResponseHeaders', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if ( xhrDetails === undefined || thisArg.readyState < thisArg.HEADERS_RECEIVED ) {
            return context.reflect();
        }
        const out = [];
        for ( const [ name, value ] of Object.entries(xhrDetails.headers) ) {
            if ( !value ) { continue; }
            out.push(`${name}: ${value}`);
        }
        if ( out.length !== 0 ) { out.push(''); }
        return out.join('\r\n');
    });
}

function proxyApplyConfig(config = '') {
    try {
        if ( typeof proxyApplyFn !== 'function' ) { return; }
        config = JSON.parse(config);
        if ( typeof config !== 'object' ) { return; }
        Object.assign(proxyApplyFn, config);
    } catch {
    }
}

function proxyApplyFn(
    target = '',
    handler = '',
    options = {}
) {
    let context = globalThis;
    let prop = target;
    for (;;) {
        const pos = prop.indexOf('.');
        if ( pos === -1 ) { break; }
        context = context[prop.slice(0, pos)];
        if ( context instanceof Object === false ) { return; }
        prop = prop.slice(pos+1);
    }
    const fn = context[prop];
    if ( typeof fn !== 'function' ) { return; }
    if ( proxyApplyFn.CtorContext === undefined ) {
        proxyApplyFn.ctorContexts = [];
        proxyApplyFn.CtorContext = class {
            constructor(...args) {
                this.init(...args);
            }
            init(callFn, callArgs) {
                this.callFn = callFn;
                this.callArgs = callArgs;
                return this;
            }
            reflect() {
                const r = Reflect.construct(this.callFn, this.callArgs);
                this.callFn = this.callArgs = this.private = undefined;
                proxyApplyFn.ctorContexts.push(this);
                return r;
            }
            static factory(...args) {
                return proxyApplyFn.ctorContexts.length !== 0
                    ? proxyApplyFn.ctorContexts.pop().init(...args)
                    : new proxyApplyFn.CtorContext(...args);
            }
        };
        proxyApplyFn.applyContexts = [];
        proxyApplyFn.ApplyContext = class {
            constructor(...args) {
                this.init(...args);
            }
            init(callFn, thisArg, callArgs) {
                this.callFn = callFn;
                this.thisArg = thisArg;
                this.callArgs = callArgs;
                return this;
            }
            reflect() {
                const r = Reflect.apply(this.callFn, this.thisArg, this.callArgs);
                this.callFn = this.thisArg = this.callArgs = this.private = undefined;
                proxyApplyFn.applyContexts.push(this);
                return r;
            }
            static factory(...args) {
                return proxyApplyFn.applyContexts.length !== 0
                    ? proxyApplyFn.applyContexts.pop().init(...args)
                    : new proxyApplyFn.ApplyContext(...args);
            }
        };
        proxyApplyFn.isCtor = new Map();
        proxyApplyFn.proxies = new WeakMap();
        if ( (options.skipToString || proxyApplyFn.skipToString) !== true ) {
            proxyApplyFn.nativeToString = Function.prototype.toString;
            const proxiedToString = new Proxy(Function.prototype.toString, {
                apply(target, thisArg) {
                    let proxied = thisArg;
                    for(;;) {
                        const fn = proxyApplyFn.proxies.get(proxied);
                        if ( fn === undefined ) { break; }
                        proxied = fn;
                    }
                    return proxyApplyFn.nativeToString.call(proxied);
                }
            });
            proxyApplyFn.proxies.set(proxiedToString, proxyApplyFn.nativeToString);
            Function.prototype.toString = proxiedToString;
        }
    }
    if ( proxyApplyFn.isCtor.has(target) === false ) {
        proxyApplyFn.isCtor.set(target, fn.prototype?.constructor === fn);
    }
    const proxyDetails = {
        apply(target, thisArg, args) {
            return handler(proxyApplyFn.ApplyContext.factory(target, thisArg, args));
        }
    };
    if ( proxyApplyFn.isCtor.get(target) ) {
        proxyDetails.construct = function(target, args) {
            return handler(proxyApplyFn.CtorContext.factory(target, args));
        };
    }
    const proxiedTarget = new Proxy(fn, proxyDetails);
    proxyApplyFn.proxies.set(proxiedTarget, fn);
    context[prop] = proxiedTarget;
}

function proxyToStringFn(proxiedFn, nativeFn) {
    if ( proxyToStringFn.proxies === undefined ) {
        proxyToStringFn.proxies = new WeakMap();
        proxyToStringFn.nativeToString = Function.prototype.toString;
        const proxiedToString = new Proxy(Function.prototype.toString, {
            apply(target, thisArg) {
                let proxied = thisArg;
                for(;;) {
                    const fn = proxyToStringFn.proxies.get(proxied);
                    if ( fn === undefined ) { break; }
                    proxied = fn;
                }
                return proxyToStringFn.nativeToString.call(proxied);
            }
        });
        proxyToStringFn.proxies.set(proxiedToString, proxyToStringFn.nativeToString);
        Function.prototype.toString = proxiedToString;
    }
    proxyToStringFn.proxies.set(proxiedFn, nativeFn);
}

function removeAttr(
    rawToken = '',
    rawSelector = '',
    behavior = '',
    ...varargs
) {
    if ( typeof rawToken !== 'string' ) { return; }
    if ( rawToken === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('remove-attr',
        rawToken, rawSelector, behavior, ...varargs
    );
    const tokens = safe.String_split.call(rawToken, /\s*\|\s*/);
    const selector = tokens.map(a => {
        const b = CSS.escape(a);
        return rawSelector.includes(`[${b}]`) ? rawSelector : `${rawSelector}[${b}]`;
    }).join(',');
    const lazily = /\basap\b/.test(behavior) === false;
    const options = safe.parseVarargs(varargs);
    if ( safe.logLevel > 1 ) {
        safe.uboLog(logPrefix, `Target selector:\n\t${selector}`);
    }
    const rmattrFromNode = node => {
        for ( const attr of tokens ) {
            if ( node.hasAttribute(attr) === false ) { continue; }
            node.removeAttribute(attr);
            safe.uboLog(logPrefix, `Removed attribute '${attr}'`);
        }
    };
    const rmattr = nodes => {
        for ( const node of nodes ?? document.querySelectorAll(selector) ) {
            rmattrFromNode(node);
        }
    };
    const rmAttrLazily = ( ) => {
        if ( rmAttrLazily.timer !== undefined ) { return; }
        rmAttrLazily.timer = onIdleFn(( ) => {
            rmAttrLazily.timer = undefined;
            rmattr();
        }, { timeout: 17 });
    };
    const mutationHandler = mutations => {
        for ( const { addedNodes, removedNodes } of mutations ) {
            for ( const node of addedNodes ) {
                if ( node.nodeType !== 1 ) { continue; }
                if ( lazily ) { return rmAttrLazily(); }
                if ( node.matches(selector) ) {
                    rmattrFromNode(node);
                }
                if ( node.childElementCount ) {
                    rmattr(node.querySelectorAll(selector));
                }
            }
            if ( lazily ) { return; }
            for ( const node of removedNodes ) {
                if ( node.nodeType !== 1 ) { continue; }
                if ( node.matches(selector) ) {
                    rmattrFromNode(node);
                }
            }
        }
    };
    const stop = ( ) => {
        if ( start.observer ) {
            start.observer.disconnect();
            start.observer = undefined;
        }
        if ( rmAttrLazily.timer ) {
            offIdleFn(rmAttrLazily.timer);
            rmAttrLazily.timer = undefined;
        }
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, 'Quitting');
        }
    };
    const start = ( ) => {
        rmattr();
        if ( /\bstay\b/.test(behavior) === false ) {
            if ( options.quitAfter === undefined ) { return; }
        }
        start.observer = new MutationObserver(mutationHandler);
        start.observer.observe(document, {
            attributes: true,
            attributeFilter: tokens,
            childList: true,
            subtree: true,
        });
        if ( options.quitAfter ) {
            runAt(( ) => {
                self.setTimeout(stop, options.quitAfter * 1000);
            }, 'load');
        }
    };
    runAt(( ) => { start(); }, safe.String_split.call(behavior, /\s+/));
}

function replaceFetchResponseFn(
    trusted = false,
    pattern = '',
    replacement = '',
    propsToMatch = '',
    ...varargs
) {
    if ( trusted !== true ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('replace-fetch-response', pattern, replacement, propsToMatch);
    if ( pattern === '*' ) { pattern = '.*'; }
    const rePattern = safe.patternToRegex(pattern);
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const extraArgs = safe.parseVarargs(varargs);
    const reIncludes = extraArgs.includes ? safe.patternToRegex(extraArgs.includes) : null;
    self.fetch = new Proxy(self.fetch, {
        apply: function(target, thisArg, args) {
            const fetchPromise = Reflect.apply(target, thisArg, args);
            if ( pattern === '' ) { return fetchPromise; }
            if ( propNeedles.size !== 0 ) {
                const props = collateFetchArgumentsFn(...args);
                const matched = matchObjectPropertiesFn(propNeedles, props);
                if ( matched === undefined ) { return fetchPromise; }
                if ( safe.logLevel > 1 ) {
                    safe.uboLog(logPrefix, `Matched "propsToMatch":\n\t${matched.join('\n\t')}`);
                }
            }
            return fetchPromise.then(responseBefore => {
                const response = responseBefore.clone();
                return response.text().then(textBefore => {
                    if ( reIncludes && reIncludes.test(textBefore) === false ) {
                        return responseBefore;
                    }
                    const textAfter = textBefore.replace(rePattern, replacement);
                    if ( textAfter === textBefore ) { return responseBefore; }
                    safe.uboLog(logPrefix, 'Replaced');
                    const responseAfter = new Response(textAfter, {
                        status: responseBefore.status,
                        statusText: responseBefore.statusText,
                        headers: responseBefore.headers,
                    });
                    Object.defineProperties(responseAfter, {
                        ok: { value: responseBefore.ok },
                        redirected: { value: responseBefore.redirected },
                        type: { value: responseBefore.type },
                        url: { value: responseBefore.url },
                    });
                    return responseAfter;
                }).catch(reason => {
                    safe.uboErr(logPrefix, reason);
                    return responseBefore;
                });
            }).catch(reason => {
                safe.uboErr(logPrefix, reason);
                return fetchPromise;
            });
        }
    });
}

function runAt(fn, when) {
    const intFromReadyState = state => {
        const targets = {
            'loading': 1, 'asap': 1,
            'interactive': 2, 'end': 2, '2': 2,
            'complete': 3, 'idle': 3, '3': 3,
        };
        const tokens = Array.isArray(state) ? state : [ state ];
        for ( const token of tokens ) {
            const prop = `${token}`;
            if ( Object.hasOwn(targets, prop) === false ) { continue; }
            return targets[prop];
        }
        return 0;
    };
    const runAt = intFromReadyState(when);
    if ( intFromReadyState(document.readyState) >= runAt ) {
        fn(); return;
    }
    const onStateChange = ( ) => {
        if ( intFromReadyState(document.readyState) < runAt ) { return; }
        fn();
        safe.removeEventListener.apply(document, args);
    };
    const safe = safeSelf();
    const args = [ 'readystatechange', onStateChange, { capture: true } ];
    safe.addEventListener.apply(document, args);
}

function runAtHtmlElementFn(fn) {
    if ( document.documentElement ) {
        fn();
        return;
    }
    const observer = new MutationObserver(( ) => {
        observer.disconnect();
        fn();
    });
    observer.observe(document, { childList: true });
}

function safeSelf() {
    if ( safeSelf.safe ) {
        return safeSelf.safe;
    }
    const self = globalThis;
    const safe = {
        'Array_from': Array.from,
        'Error': self.Error,
        'Function_toString': Function.prototype.call.bind(self.Function.prototype.toString),
        'Math_floor': Math.floor,
        'Math_max': Math.max,
        'Math_min': Math.min,
        'Math_random': Math.random,
        'Object': Object,
        'Object_defineProperty': Object.defineProperty.bind(Object),
        'Object_defineProperties': Object.defineProperties.bind(Object),
        'Object_fromEntries': Object.fromEntries.bind(Object),
        'Object_getOwnPropertyDescriptor': Object.getOwnPropertyDescriptor.bind(Object),
        'Object_hasOwn': Object.hasOwn.bind(Object),
        'Object_toString': Object.prototype.toString,
        'RegExp': self.RegExp,
        'RegExp_test': Function.prototype.call.bind(self.RegExp.prototype.test),
        'RegExp_exec': self.RegExp.prototype.exec,
        'Request_clone': self.Request.prototype.clone,
        'String': self.String,
        'String_fromCharCode': String.fromCharCode,
        'String_includes': String.prototype.includes,
        'String_split': String.prototype.split,
        'XMLHttpRequest': self.XMLHttpRequest,
        'XMLHttpRequest_open': Function.prototype.call.bind(self.XMLHttpRequest.prototype.open),
        'XMLHttpRequest_send': Function.prototype.call.bind(self.XMLHttpRequest.prototype.send),
        'addEventListener': self.EventTarget.prototype.addEventListener,
        'removeEventListener': self.EventTarget.prototype.removeEventListener,
        'fetch': self.fetch,
        'JSON': self.JSON,
        'JSON_parse': Function.prototype.call.bind(self.JSON.parse, self.JSON),
        'JSON_stringify': Function.prototype.call.bind(self.JSON.stringify, self.JSON),
        'structuredClone': Function.prototype.call.bind(self.structuredClone, self),
        'log': console.log.bind(console),
        // Properties
        logLevel: 0,
        // Methods
        makeLogPrefix(...args) {
            return this.sendToLogger && `[${args.join(' \u205D ')}]` || '';
        },
        uboLog(...args) {
            if ( this.sendToLogger === undefined ) { return; }
            if ( args === undefined || args[0] === '' ) { return; }
            return this.sendToLogger('info', ...args);
            
        },
        uboErr(...args) {
            if ( this.sendToLogger === undefined ) { return; }
            if ( args === undefined || args[0] === '' ) { return; }
            return this.sendToLogger('error', ...args);
        },
        escapeRegexChars(s) {
            return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        },
        initPattern(pattern, options = {}) {
            if ( pattern === '' ) {
                return { matchAll: true, expect: true };
            }
            const expect = (options.canNegate !== true || pattern.startsWith('!') === false);
            if ( expect === false ) {
                pattern = pattern.slice(1);
            }
            const match = /^\/(.+)\/([gimsu]*)$/.exec(pattern);
            if ( match !== null ) {
                return {
                    re: new this.RegExp(
                        match[1],
                        match[2] || options.flags
                    ),
                    expect,
                };
            }
            if ( options.flags !== undefined ) {
                return {
                    re: new this.RegExp(this.escapeRegexChars(pattern),
                        options.flags
                    ),
                    expect,
                };
            }
            return { pattern, expect };
        },
        testPattern(details, haystack) {
            if ( details.matchAll ) { return true; }
            if ( details.re ) {
                return this.RegExp_test(details.re, haystack) === details.expect;
            }
            return this.String_includes.call(`${haystack}`, details.pattern) === details.expect;
        },
        patternToRegex(pattern, flags = undefined, verbatim = false) {
            if ( pattern === '' ) { return /^/; }
            const match = /^\/(.+)\/([gimsu]*)$/.exec(pattern);
            if ( match === null ) {
                const reStr = this.escapeRegexChars(pattern);
                return new RegExp(verbatim ? `^${reStr}$` : reStr, flags);
            }
            try {
                return new RegExp(match[1], match[2] || undefined);
            }
            catch {
            }
            return /^/;
        },
        parseVarargs(varargs) {
            const entries = varargs.reduce((out, v, i, a) => {
                if ( i & 1 ) { return out; }
                const rawValue = a[i+1];
                const value = /^\d+$/.test(rawValue)
                    ? parseInt(rawValue, 10)
                    : rawValue;
                out.push([ a[i], value ]);
                return out;
            }, []);
            return this.Object_fromEntries(entries);
        },
    };
    safeSelf.safe = safe;
    if ( scriptletGlobals.bcSecret === undefined ) { return safe; }
    // This is executed only when the logger is opened
    safe.logLevel = scriptletGlobals.logLevel || 1;
    let lastLogType = '';
    let lastLogText = '';
    let lastLogTime = 0;
    safe.toLogText = (type, ...args) => {
        if ( args.length === 0 ) { return; }
        const strs = args.map(a => {
            if ( typeof a === 'object' ) {
                try { return safe.JSON_stringify(a); } catch { }
            }
            return `${a}`;
        });
        const text = `[${document.location.hostname || document.location.href}]${strs.join(' ')}`;
        if ( text === lastLogText && type === lastLogType ) {
            if ( (Date.now() - lastLogTime) < 5000 ) { return; }
        }
        lastLogType = type;
        lastLogText = text;
        lastLogTime = Date.now();
        return text;
    };
    try {
        const bc = new self.BroadcastChannel(scriptletGlobals.bcSecret);
        const postMessage = self.BroadcastChannel.prototype.postMessage.bind(bc);
        let bcBuffer = [];
        safe.sendToLogger = (type, ...args) => {
            const text = safe.toLogText(type, ...args);
            if ( text === undefined ) { return; }
            if ( bcBuffer === undefined ) {
                return postMessage({ what: 'messageToLogger', type, text });
            }
            bcBuffer.push({ type, text });
        };
        bc.onmessage = ev => {
            const msg = ev.data;
            switch ( msg ) {
            case 'iamready!':
                if ( bcBuffer === undefined ) { break; }
                bcBuffer.forEach(({ type, text }) =>
                    postMessage({ what: 'messageToLogger', type, text })
                );
                bcBuffer = undefined;
                break;
            case 'setScriptletLogLevelToOne':
                safe.logLevel = 1;
                break;
            case 'setScriptletLogLevelToTwo':
                safe.logLevel = 2;
                break;
            }
        };
        postMessage('areyouready?');
    } catch {
        safe.sendToLogger = (type, ...args) => {
            const text = safe.toLogText(type, ...args);
            if ( text === undefined ) { return; }
            safe.log(`uBO ${text}`);
        };
    }
    return safe;
}

function setConstant(
    ...args
) {
    setConstantFn(false, ...args);
}

function setConstantFn(
    trusted = false,
    chain = '',
    rawValue = '',
    ...varargs
) {
    if ( chain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('set-constant', chain, rawValue);
    const extraArgs = safe.parseVarargs(varargs);
    function setConstant(chain, rawValue) {
        const trappedProp = (( ) => {
            const pos = chain.lastIndexOf('.');
            if ( pos === -1 ) { return chain; }
            return chain.slice(pos+1);
        })();
        const cloakFunc = fn => {
            safe.Object_defineProperty(fn, 'name', { value: trappedProp });
            return new Proxy(fn, {
                defineProperty(target, prop) {
                    if ( prop !== 'toString' ) {
                        return Reflect.defineProperty(...arguments);
                    }
                    return true;
                },
                deleteProperty(target, prop) {
                    if ( prop !== 'toString' ) {
                        return Reflect.deleteProperty(...arguments);
                    }
                    return true;
                },
                get(target, prop) {
                    if ( prop === 'toString' ) {
                        return function() {
                            return `function ${trappedProp}() { [native code] }`;
                        }.bind(null);
                    }
                    return Reflect.get(...arguments);
                },
            });
        };
        if ( trappedProp === '' ) { return; }
        const thisScript = document.currentScript;
        let normalValue = validateConstantFn(trusted, rawValue, extraArgs);
        if ( rawValue === 'noopFunc' || rawValue === 'trueFunc' || rawValue === 'falseFunc' ) {
            normalValue = cloakFunc(normalValue);
        }
        let aborted = false;
        const mustAbort = function(v) {
            if ( trusted ) { return false; }
            if ( aborted ) { return true; }
            aborted =
                (v !== undefined && v !== null) &&
                (normalValue !== undefined && normalValue !== null) &&
                (typeof v !== typeof normalValue);
            if ( aborted ) {
                safe.uboLog(logPrefix, `Aborted because value set to ${v}`);
            }
            return aborted;
        };
        // https://github.com/uBlockOrigin/uBlock-issues/issues/156
        //   Support multiple trappers for the same property.
        const trapProp = function(owner, prop, configurable, handler) {
            if ( handler.init(configurable ? owner[prop] : normalValue) === false ) { return; }
            const odesc = safe.Object_getOwnPropertyDescriptor(owner, prop);
            let prevGetter, prevSetter;
            if ( odesc instanceof safe.Object ) {
                owner[prop] = normalValue;
                if ( odesc.get instanceof Function ) {
                    prevGetter = odesc.get;
                }
                if ( odesc.set instanceof Function ) {
                    prevSetter = odesc.set;
                }
            }
            try {
                safe.Object_defineProperty(owner, prop, {
                    configurable,
                    get() {
                        if ( prevGetter !== undefined ) {
                            prevGetter();
                        }
                        return handler.getter();
                    },
                    set(a) {
                        if ( prevSetter !== undefined ) {
                            prevSetter(a);
                        }
                        handler.setter(a);
                    }
                });
                safe.uboLog(logPrefix, 'Trap installed');
            } catch(ex) {
                safe.uboErr(logPrefix, ex);
            }
        };
        const trapChain = function(owner, chain) {
            const pos = chain.indexOf('.');
            if ( pos === -1 ) {
                trapProp(owner, chain, false, {
                    v: undefined,
                    init: function(v) {
                        if ( mustAbort(v) ) { return false; }
                        this.v = v;
                        return true;
                    },
                    getter: function() {
                        if ( document.currentScript === thisScript ) {
                            return this.v;
                        }
                        safe.uboLog(logPrefix, 'Property read');
                        return normalValue;
                    },
                    setter: function(a) {
                        if ( mustAbort(a) === false ) { return; }
                        normalValue = a;
                    }
                });
                return;
            }
            const prop = chain.slice(0, pos);
            const v = owner[prop];
            chain = chain.slice(pos + 1);
            if ( v instanceof safe.Object || typeof v === 'object' && v !== null ) {
                trapChain(v, chain);
                return;
            }
            trapProp(owner, prop, true, {
                v: undefined,
                init: function(v) {
                    this.v = v;
                    return true;
                },
                getter: function() {
                    return this.v;
                },
                setter: function(a) {
                    this.v = a;
                    if ( a instanceof safe.Object ) {
                        trapChain(a, chain);
                    }
                }
            });
        };
        trapChain(window, chain);
    }
    runAt(( ) => {
        setConstant(chain, rawValue);
    }, extraArgs.runAt);
}

function spoofCSS(
    selector,
    ...args
) {
    if ( typeof selector !== 'string' ) { return; }
    if ( selector === '' ) { return; }
    const toCamelCase = s => s.replace(/-[a-z]/g, s => s.charAt(1).toUpperCase());
    const propToValueMap = new Map();
    const privatePropToValueMap = new Map();
    for ( let i = 0; i < args.length; i += 2 ) {
        const prop = toCamelCase(args[i+0]);
        if ( prop === '' ) { break; }
        const value = args[i+1];
        if ( typeof value !== 'string' ) { break; }
        if ( prop.charCodeAt(0) === 0x5F /* _ */ ) {
            privatePropToValueMap.set(prop, value);
        } else {
            propToValueMap.set(prop, value);
        }
    }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('spoof-css', selector, ...args);
    const instanceProperties = [ 'cssText', 'length', 'parentRule' ];
    const spoofStyle = (prop, real) => {
        const normalProp = toCamelCase(prop);
        const shouldSpoof = propToValueMap.has(normalProp);
        const value = shouldSpoof ? propToValueMap.get(normalProp) : real;
        if ( shouldSpoof ) {
            safe.uboLog(logPrefix, `Spoofing ${prop} to ${value}`);
        }
        return value;
    };
    const cloackFunc = (fn, thisArg, name) => {
        const trap = fn.bind(thisArg);
        Object.defineProperty(trap, 'name', { value: name });
        Object.defineProperty(trap, 'toString', {
            value: ( ) => `function ${name}() { [native code] }`
        });
        return trap;
    };
    self.getComputedStyle = new Proxy(self.getComputedStyle, {
        apply: function(target, thisArg, args) {
            // eslint-disable-next-line no-debugger
            if ( privatePropToValueMap.has('_debug') ) { debugger; }
            const style = Reflect.apply(target, thisArg, args);
            const targetElements = new WeakSet(document.querySelectorAll(selector));
            if ( targetElements.has(args[0]) === false ) { return style; }
            const proxiedStyle = new Proxy(style, {
                get(target, prop) {
                    if ( typeof target[prop] === 'function' ) {
                        if ( prop === 'getPropertyValue' ) {
                            return cloackFunc(function getPropertyValue(prop) {
                                return spoofStyle(prop, target[prop]);
                            }, target, 'getPropertyValue');
                        }
                        return cloackFunc(target[prop], target, prop);
                    }
                    if ( instanceProperties.includes(prop) ) {
                        return Reflect.get(target, prop);
                    }
                    return spoofStyle(prop, Reflect.get(target, prop));
                },
                getOwnPropertyDescriptor(target, prop) {
                    if ( propToValueMap.has(prop) ) {
                        return {
                            configurable: true,
                            enumerable: true,
                            value: propToValueMap.get(prop),
                            writable: true,
                        };
                    }
                    return Reflect.getOwnPropertyDescriptor(target, prop);
                },
            });
            return proxiedStyle;
        },
        get(target, prop) {
            if ( prop === 'toString' ) {
                return target.toString.bind(target);
            }
            return Reflect.get(target, prop);
        },
    });
    Element.prototype.getBoundingClientRect = new Proxy(Element.prototype.getBoundingClientRect, {
        apply: function(target, thisArg, args) {
            // eslint-disable-next-line no-debugger
            if ( privatePropToValueMap.has('_debug') ) { debugger; }
            const rect = Reflect.apply(target, thisArg, args);
            const targetElements = new WeakSet(document.querySelectorAll(selector));
            if ( targetElements.has(thisArg) === false ) { return rect; }
            let { x, y, height, width } = rect;
            if ( privatePropToValueMap.has('_rectx') ) {
                x = parseFloat(privatePropToValueMap.get('_rectx'));
            }
            if ( privatePropToValueMap.has('_recty') ) {
                y = parseFloat(privatePropToValueMap.get('_recty'));
            }
            if ( privatePropToValueMap.has('_rectw') ) {
                width = parseFloat(privatePropToValueMap.get('_rectw'));
            } else if ( propToValueMap.has('width') ) {
                width = parseFloat(propToValueMap.get('width'));
            }
            if ( privatePropToValueMap.has('_recth') ) {
                height = parseFloat(privatePropToValueMap.get('_recth'));
            } else if ( propToValueMap.has('height') ) {
                height = parseFloat(propToValueMap.get('height'));
            }
            return new self.DOMRect(x, y, width, height);
        },
        get(target, prop) {
            if ( prop === 'toString' ) {
                return target.toString.bind(target);
            }
            return Reflect.get(target, prop);
        },
    });
}

function trapPropertyFn(propChain, handler, options = {}) {
    if ( propChain === '' ) { return; }
    let owner = self;
    let prop = propChain;
    for (;;) {
        const pos = prop.indexOf('.');
        if ( pos === -1 ) { break; }
        owner = owner[prop.slice(0, pos)];
        if ( owner instanceof Object === false ) { return; }
        prop = prop.slice(pos + 1);
    }
    const safe = safeSelf();
    if ( trapPropertyFn.db === undefined ) {
        trapPropertyFn.db = new WeakMap();
        trapPropertyFn.entryFromContext = (owner, prop) => {
            const handlers = trapPropertyFn.db.get(owner);
            return handlers?.get(prop);
        };
        trapPropertyFn.getter = (owner, prop) => {
            const entry = trapPropertyFn.entryFromContext(owner, prop);
            if ( entry === undefined ) { return; }
            let r = entry.value;
            for ( const desc of entry.stack ) {
                try { r = desc.get.call(owner); } catch (e) {
                    if ( entry.canThrow ) { throw e; }
                }
            }
            return r;
        };
        trapPropertyFn.setter = (owner, prop, value) => {
            const entry = trapPropertyFn.entryFromContext(owner, prop);
            if ( entry === undefined ) { return; }
            entry.value = value;
            for ( const desc of entry.stack ) {
                try { desc.set.call(owner, value); } catch (e) {
                    if ( entry.canThrow ) { throw e; }
                }
            }
        };
    }
    const { db } = trapPropertyFn;
    const handlers = db.get(owner) || new Map();
    if ( handlers.size === 0 ) {
        db.set(owner, handlers);
    }
    const entry = handlers.get(prop) || {
        value: owner[prop],
        stack: [],
    };
    entry.stack.push(handler);
    if ( entry.stack.length > 1 ) { return entry.value; }
    Object.assign(entry, options);
    handlers.set(prop, entry);
    const desc = safe.Object_getOwnPropertyDescriptor(owner, prop);
    if ( desc instanceof safe.Object ) {
        if ( desc.get || desc.set ) {
            entry.stack.push(desc);
        }
    }
    try {
        safe.Object_defineProperty(owner, prop, {
            get() {
                return trapPropertyFn.getter(owner, prop);
            },
            set(value) {
                trapPropertyFn.setter(owner, prop, value);
            }
        });
    } catch {
    }
    return entry.value;
}

function trustedEditInboundObject(propChain = '', argPos = '', jsonq = '') {
    editInboundObjectFn(true, propChain, argPos, jsonq);
}

function trustedJsonEdit(jsonq = '', ...varargs) {
    jsonEditFn(true, jsonq, ...varargs);
}

function trustedJsonEditFetchResponse(jsonq = '', ...args) {
    jsonEditFetchResponseFn(true, jsonq, ...args);
}

function trustedJsonEditXhrResponse(jsonq = '', ...args) {
    jsonEditXhrResponseFn(true, jsonq, ...args);
}

function trustedOverrideElementMethod(
    methodPath = '',
    selector = '',
    disposition = '',
    ...varargs
) {
    if ( methodPath === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-override-element-method', methodPath, selector, disposition);
    const extraArgs = safe.parseVarargs(varargs);
    proxyApplyFn(methodPath, function(context) {
        let override = selector === '';
        if ( override === false ) {
            const { thisArg } = context;
            try {
                override = thisArg.closest(selector) === thisArg;
            } catch {
            }
        }
        if ( override === false ) {
            return context.reflect();
        }
        safe.uboLog(logPrefix, 'Overridden');
        if ( disposition === '' ) { return; }
        if ( disposition === 'debug' && safe.logLevel !== 0 ) {
            debugger; // eslint-disable-line no-debugger
        }
        if ( disposition === 'throw' ) {
            throw new ReferenceError();
        }
        return validateConstantFn(true, disposition, extraArgs);
    });
}

function trustedPreventDomBypass(
    methodPath = '',
    targetProp = ''
) {
    if ( methodPath === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-prevent-dom-bypass', methodPath, targetProp);
    const elemQSA = self.Element.prototype.querySelectorAll;
    const fragQSA = self.DocumentFragment.prototype.querySelectorAll;
    proxyApplyFn(methodPath, function(context) {
        // Collect embedded contexts nested in the inserted nodes before the
        // call, since a DocumentFragment is emptied once inserted.
        const elems = new Set();
        for ( const arg of context.callArgs ) {
            let descendants;
            if ( arg instanceof HTMLElement ) {
                elems.add(arg);
                descendants = elemQSA.call(arg, 'iframe,frame,object');
            } else if ( arg instanceof DocumentFragment ) {
                descendants = fragQSA.call(arg, 'iframe,frame,object');
            }
            if ( descendants === undefined ) { continue; }
            for ( const elem of descendants ) { elems.add(elem); }
        }
        const r = context.reflect();
        if ( elems.size === 0 ) { return r; }
        for ( const elem of elems ) {
            try {
                if ( `${elem.contentWindow}` !== '[object Window]' ) { continue; }
                if ( elem.contentWindow.location.href !== 'about:blank' ) {
                    if ( elem.contentWindow.location.href !== self.location.href ) {
                        continue;
                    }
                }
                if ( targetProp !== '' ) {
                    const chains = targetProp.split(/\s+/);
                    for ( let chain of chains ) {
                        let me = self, it = elem.contentWindow;
                        for (;;) {
                            const pos = chain.indexOf('.');
                            if ( pos === -1 ) { break; }
                            const prop = chain.slice(0, pos);
                            me = me[prop]; it = it[prop];
                            chain = chain.slice(pos+1);
                        }
                        it[chain] = me[chain];
                    }
                } else {
                    // Hand out the parent context only while the embedded
                    // context is same-origin (i.e. usable for a bypass); once
                    // it has navigated cross-origin, give back the real one so
                    // that legitimate embeds (postMessage etc.) keep working.
                    const realWin = elem.contentWindow;
                    Object.defineProperty(elem, 'contentWindow', {
                        get() {
                            try { void realWin.location.href; } catch { return realWin; }
                            return self;
                        },
                    });
                }
                safe.uboLog(logPrefix, 'Bypass prevented');
            } catch {
            }
        }
        return r;
    });
}

function trustedPreventFetch(...args) {
    preventFetchFn(true, ...args);
}

function trustedPreventXhr(...args) {
    preventXhrFn(true, ...args);
}

function trustedReplaceArgument(
    propChain = '',
    argposRaw = '',
    argraw = '',
    ...varargs
) {
    if ( propChain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-argument', propChain, argposRaw, argraw);
    const argoffset = parseInt(argposRaw, 10) || 0;
    const extraArgs = safe.parseVarargs(varargs);
    let replacer;
    if ( argraw.startsWith('repl:/') ) {
        const parsed = parseReplaceFn(argraw.slice(5));
        if ( parsed === undefined ) { return; }
        replacer = arg => `${arg}`.replace(replacer.re, replacer.replacement);
        Object.assign(replacer, parsed);
    } else if ( argraw.startsWith('add:') ) {
        const delta = parseFloat(argraw.slice(4));
        if ( isNaN(delta) ) { return; }
        replacer = arg => Number(arg) + delta;
    } else {
        const value = validateConstantFn(true, argraw, extraArgs);
        replacer = ( ) => value;
    }
    const reCondition = extraArgs.condition
        ? safe.patternToRegex(`${extraArgs.condition}`)
        : /^/;
    const getArg = context => {
        if ( argposRaw === 'this' ) { return context.thisArg; }
        const { callArgs } = context;
        const argpos = argoffset >= 0 ? argoffset : callArgs.length - argoffset;
        if ( argpos < 0 || argpos >= callArgs.length ) { return; }
        context.private = { argpos };
        return callArgs[argpos];
    };
    const setArg = (context, value) => {
        if ( argposRaw === 'this' ) {
            if ( value !== context.thisArg ) {
                context.thisArg = value;
            }
        } else if ( context.private ) {
            context.callArgs[context.private.argpos] = value;
        }
    };
    proxyApplyFn(propChain, function(context) {
        if ( argposRaw === '' ) {
            safe.uboLog(logPrefix, `Arguments:\n${context.callArgs.join('\n')}`);
            return context.reflect();
        }
        const argBefore = getArg(context);
        if ( extraArgs.condition !== undefined ) {
            if ( safe.RegExp_test(reCondition, argBefore) === false ) {
                return context.reflect();
            }
        }
        const argAfter = replacer(argBefore);
        if ( argAfter !== argBefore ) {
            setArg(context, argAfter);
            safe.uboLog(logPrefix, 'Replaced argument:\nBefore:', argBefore, '\nAfter:', argAfter);
        }
        return context.reflect();
    });
}

function trustedReplaceFetchResponse(...args) {
    replaceFetchResponseFn(true, ...args);
}

function trustedReplaceOutboundText(
    propChain = '',
    rawPattern = '',
    rawReplacement = '',
    ...varargs
) {
    if ( propChain === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-outbound-text', propChain, rawPattern, rawReplacement, ...varargs);
    const rePattern = safe.patternToRegex(rawPattern);
    const replacement = rawReplacement.startsWith('json:')
        ? safe.JSON_parse(rawReplacement.slice(5))
        : rawReplacement;
    const extraArgs = safe.parseVarargs(varargs);
    const reCondition = safe.patternToRegex(extraArgs.condition || '');
    proxyApplyFn(propChain, function(context) {
        const encodedTextBefore = context.reflect();
        let textBefore = encodedTextBefore;
        if ( extraArgs.encoding === 'base64' ) {
            try { textBefore = self.atob(encodedTextBefore); }
            catch { return encodedTextBefore; }
        }
        if ( rawPattern === '' ) {
            safe.uboLog(logPrefix, 'Decoded outbound text:\n', textBefore);
            return encodedTextBefore;
        }
        reCondition.lastIndex = 0;
        if ( reCondition.test(textBefore) === false ) { return encodedTextBefore; }
        const textAfter = textBefore.replace(rePattern, replacement);
        if ( textAfter === textBefore ) { return encodedTextBefore; }
        safe.uboLog(logPrefix, 'Matched and replaced');
        if ( safe.logLevel > 1 ) {
            safe.uboLog(logPrefix, 'Modified decoded outbound text:\n', textAfter);
        }
        let encodedTextAfter = textAfter;
        if ( extraArgs.encoding === 'base64' ) {
            encodedTextAfter = self.btoa(textAfter);
        }
        return encodedTextAfter;
    });
}

function trustedReplaceXhrResponse(
    pattern = '',
    replacement = '',
    propsToMatch = '',
    ...varargs
) {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-xhr-response', pattern, replacement, propsToMatch);
    const xhrInstances = new WeakMap();
    if ( pattern === '*' ) { pattern = '.*'; }
    const rePattern = safe.patternToRegex(pattern);
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const extraArgs = safe.parseVarargs(varargs);
    const reIncludes = extraArgs.includes ? safe.patternToRegex(extraArgs.includes) : null;
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const outerXhr = this;
            const xhrDetails = { method, url };
            let outcome = 'match';
            if ( propNeedles.size !== 0 ) {
                if ( matchObjectPropertiesFn(propNeedles, xhrDetails) === undefined ) {
                    outcome = 'nomatch';
                }
            }
            if ( outcome === 'match' ) {
                if ( safe.logLevel > 1 ) {
                    safe.uboLog(logPrefix, `Matched "propsToMatch"`);
                }
                xhrInstances.set(outerXhr, xhrDetails);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if ( xhrDetails === undefined ) {
                return innerResponse;
            }
            const responseLength = typeof innerResponse === 'string'
                ? innerResponse.length
                : undefined;
            if ( xhrDetails.lastResponseLength !== responseLength ) {
                xhrDetails.response = undefined;
                xhrDetails.lastResponseLength = responseLength;
            }
            if ( xhrDetails.response !== undefined ) {
                return xhrDetails.response;
            }
            if ( typeof innerResponse !== 'string' ) {
                return (xhrDetails.response = innerResponse);
            }
            if ( reIncludes && reIncludes.test(innerResponse) === false ) {
                return (xhrDetails.response = innerResponse);
            }
            const textBefore = innerResponse;
            const textAfter = textBefore.replace(rePattern, replacement);
            if ( textAfter !== textBefore ) {
                safe.uboLog(logPrefix, 'Match');
            }
            return (xhrDetails.response = textAfter);
        }
        get responseText() {
            const response = this.response;
            if ( typeof response !== 'string' ) {
                return super.responseText;
            }
            return response;
        }
    };
}

function trustedSetConstant(
    ...args
) {
    setConstantFn(true, ...args);
}

function trustedSuppressNativeMethod(
    methodPath = '',
    signature = '',
    how = '',
    stack = ''
) {
    if ( methodPath === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-suppress-native-method', methodPath, signature, how, stack);
    const signatureArgs = safe.String_split.call(signature, /\s*\|\s*/).map(v => {
        if ( /^".*"$/.test(v) ) {
            return { type: 'pattern', re: safe.patternToRegex(v.slice(1, -1)) };
        }
        if ( /^\/.+\/$/.test(v) ) {
            return { type: 'pattern', re: safe.patternToRegex(v) };
        }
        if ( v === 'false' ) {
            return { type: 'exact', value: false };
        }
        if ( v === 'true' ) {
            return { type: 'exact', value: true };
        }
        if ( v === 'null' ) {
            return { type: 'exact', value: null };
        }
        if ( v === 'undefined' ) {
            return { type: 'exact', value: undefined };
        }
    });
    const stackNeedle = safe.initPattern(stack, { canNegate: true });
    proxyApplyFn(methodPath, function(context) {
        const { callArgs } = context;
        if ( signature === '' ) {
            safe.uboLog(logPrefix, `Arguments:\n${callArgs.join('\n')}`);
            return context.reflect();
        }
        for ( let i = 0; i < signatureArgs.length; i++ ) {
            const signatureArg = signatureArgs[i];
            if ( signatureArg === undefined ) { continue; }
            const targetArg = i < callArgs.length ? callArgs[i] : undefined;
            if ( signatureArg.type === 'exact' ) {
                if ( targetArg !== signatureArg.value ) {
                    return context.reflect();
                }
            }
            if ( signatureArg.type === 'pattern' ) {
                if ( safe.RegExp_test(signatureArg.re, targetArg) === false ) {
                    return context.reflect();
                }
            }
        }
        if ( stackNeedle.matchAll !== true ) {
            const logLevel = safe.logLevel > 1 ? 'all' : '';
            if ( matchesStackTraceFn(stackNeedle, logLevel) === false ) {
                return context.reflect();
            }
        }
        if ( how === 'debug' ) {
            debugger; // eslint-disable-line no-debugger
            return context.reflect();
        }
        safe.uboLog(logPrefix, `Suppressed:\n${callArgs.join('\n')}`);
        if ( how === 'abort' ) {
            throw new ReferenceError();
        }
    });
}

function validateConstantFn(trusted, raw, extraArgs = {}) {
    const safe = safeSelf();
    let value;
    if ( raw === 'undefined' ) {
        value = undefined;
    } else if ( raw === 'false' ) {
        value = false;
    } else if ( raw === 'true' ) {
        value = true;
    } else if ( raw === 'null' ) {
        value = null;
    } else if ( raw === "''" || raw === '' ) {
        value = '';
    } else if ( raw === '[]' || raw === 'emptyArr' ) {
        value = [];
    } else if ( raw === '{}' || raw === 'emptyObj' ) {
        value = {};
    } else if ( raw === 'noopFunc' ) {
        value = function(){};
    } else if ( raw === 'trueFunc' ) {
        value = function(){ return true; };
    } else if ( raw === 'falseFunc' ) {
        value = function(){ return false; };
    } else if ( raw === 'throwFunc' ) {
        value = function(){ throw ''; };
    } else if ( /^-?\d+$/.test(raw) ) {
        value = parseInt(raw);
        if ( isNaN(raw) ) { return; }
        if ( Math.abs(raw) > 0x7FFF ) { return; }
    } else if ( trusted ) {
        if ( raw.startsWith('json:') ) {
            try { value = safe.JSON_parse(raw.slice(5)); } catch { return; }
        } else if ( raw.startsWith('{') && raw.endsWith('}') ) {
            try { value = safe.JSON_parse(raw).value; } catch { return; }
        }
    } else {
        return;
    }
    if ( extraArgs.as !== undefined ) {
        if ( extraArgs.as === 'function' ) {
            return ( ) => value;
        } else if ( extraArgs.as === 'callback' ) {
            return ( ) => (( ) => value);
        } else if ( extraArgs.as === 'resolved' ) {
            return Promise.resolve(value);
        } else if ( extraArgs.as === 'rejected' ) {
            return Promise.reject(value);
        }
    }
    return value;
}

function xmlPrune(
    selector = '',
    selectorCheck = '',
    urlPattern = '',
    ...varargs
) {
    if ( typeof selector !== 'string' ) { return; }
    if ( selector === '' ) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('xml-prune', selector, selectorCheck, urlPattern);
    const reUrl = safe.patternToRegex(urlPattern);
    const extraArgs = safe.parseVarargs(varargs);
    const queryAll = (xmlDoc, selector) => {
        const isXpath = /^xpath\(.+\)$/.test(selector);
        if ( isXpath === false ) {
            return Array.from(xmlDoc.querySelectorAll(selector));
        }
        const xpr = xmlDoc.evaluate(
            selector.slice(6, -1),
            xmlDoc,
            null,
            XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE,
            null
        );
        const out = [];
        for ( let i = 0; i < xpr.snapshotLength; i++ ) {
            const node = xpr.snapshotItem(i);
            out.push(node);
        }
        return out;
    };
    const pruneFromDoc = xmlDoc => {
        try {
            if ( selectorCheck !== '' && xmlDoc.querySelector(selectorCheck) === null ) {
                return xmlDoc;
            }
            if ( extraArgs.logdoc ) {
                const serializer = new XMLSerializer();
                safe.uboLog(logPrefix, `Document is\n\t${serializer.serializeToString(xmlDoc)}`);
            }
            const items = queryAll(xmlDoc, selector);
            if ( items.length === 0 ) { return xmlDoc; }
            safe.uboLog(logPrefix, `Removing ${items.length} items`);
            for ( const item of items ) {
                if ( item.nodeType === 1 ) {
                    item.remove();
                } else if ( item.nodeType === 2 ) {
                    item.ownerElement.removeAttribute(item.nodeName);
                }
                safe.uboLog(logPrefix, `${item.constructor.name}.${item.nodeName} removed`);
            }
        } catch(ex) {
            safe.uboErr(logPrefix, `Error: ${ex}`);
        }
        return xmlDoc;
    };
    const pruneFromText = text => {
        if ( (/^\s*</.test(text) && />\s*$/.test(text)) === false ) {
            return text;
        }
        try {
            const xmlParser = new DOMParser();
            const xmlDoc = xmlParser.parseFromString(text, 'text/xml');
            pruneFromDoc(xmlDoc);
            const serializer = new XMLSerializer();
            text = serializer.serializeToString(xmlDoc);
        } catch {
        }
        return text;
    };
    const urlFromArg = arg => {
        if ( typeof arg === 'string' ) { return arg; }
        if ( arg instanceof Request ) { return arg.url; }
        return String(arg);
    };
    self.fetch = new Proxy(self.fetch, {
        apply: function(target, thisArg, args) {
            const fetchPromise = Reflect.apply(target, thisArg, args);
            if ( reUrl.test(urlFromArg(args[0])) === false ) {
                return fetchPromise;
            }
            return fetchPromise.then(responseBefore => {
                const response = responseBefore.clone();
                return response.text().then(text => {
                    const responseAfter = new Response(pruneFromText(text), {
                        status: responseBefore.status,
                        statusText: responseBefore.statusText,
                        headers: responseBefore.headers,
                    });
                    Object.defineProperties(responseAfter, {
                        ok: { value: responseBefore.ok },
                        redirected: { value: responseBefore.redirected },
                        type: { value: responseBefore.type },
                        url: { value: responseBefore.url },
                    });
                    return responseAfter;
                }).catch(( ) =>
                    responseBefore
                );
            });
        }
    });
    modifyXhrResponseFn(urlPattern, (xhr, before) => {
        if ( before instanceof XMLDocument ) {
            return pruneFromDoc(before);
        }
        if ( typeof before === 'string' ) {
            return pruneFromText(before);
        }
        return before;
    });
}

function zeta_af9c179da64340538f97bfdef53330ef() { // fingerprint2.js
// Reference:
// https://github.com/fingerprintjs/fingerprintjs/tree/v2

(function() {
    'use strict';
    const hex32 = len => {
        return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)
            .toString(16)
            .slice(-len)
            .padStart(len, '0');
    };
    const browserId = `${hex32(8)}${hex32(8)}${hex32(8)}${hex32(8)}`;
    const fp2 = function(){};
    fp2.get = function(opts, cb) {
        if ( !cb  ) { cb = opts; }
        setTimeout(( ) => { cb([]); }, 1);
    };
    fp2.getPromise = function() {
        return Promise.resolve([]);
    };
    fp2.getV18 = function() {
        return browserId;
    };
    fp2.x64hash128 = function() {
        return browserId;
    };
    fp2.prototype = {
        get: function(opts, cb) {
            if ( !cb  ) { cb = opts; }
            setTimeout(( ) => { cb(browserId, []); }, 1);
        },
    };
    self.Fingerprint2 = self.Fingerprint = fp2;
})();
}

function zeta_afa6fe7254a74d41ab0cbdedf271288a() { // google-ima.js
'use strict';





if (!window.google || !window.google.ima || !window.google.ima.VERSION) {
  const VERSION = "3.764.0";
  const ima = {};

  class AdDisplayContainer {
    constructor(containerElement) {
      const divElement = document.createElement("div");
      divElement.style.setProperty("display", "none", "important");
      divElement.style.setProperty("visibility", "collapse", "important");
      containerElement.appendChild(divElement);
    }
    destroy() {}
    initialize() {}
  }

  class ImaSdkSettings {
    constructor() {
      this.c = true;
      this.f = {};
      this.i = false;
      this.l = "";
      this.p = "";
      this.r = 0;
      this.t = "";
      this.v = "";
    }
    getCompanionBackfill() {}
    getDisableCustomPlaybackForIOS10Plus() {
      return this.i;
    }
    getFeatureFlags() {
      return this.f;
    }
    getLocale() {
      return this.l;
    }
    getNumRedirects() {
      return this.r;
    }
    getPlayerType() {
      return this.t;
    }
    getPlayerVersion() {
      return this.v;
    }
    getPpid() {
      return this.p;
    }
    isCookiesEnabled() {
      return this.c;
    }
    setAutoPlayAdBreaks() {}
    setCompanionBackfill() {}
    setCookiesEnabled(c) {
      this.c = !!c;
    }
    setDisableCustomPlaybackForIOS10Plus(i) {
      this.i = !!i;
    }
    setFeatureFlags(f) {
      this.f = f;
    }
    setLocale(l) {
      this.l = l;
    }
    setNumRedirects(r) {
      this.r = r;
    }
    setPlayerType(t) {
      this.t = t;
    }
    setPlayerVersion(v) {
      this.v = v;
    }
    setPpid(p) {
      this.p = p;
    }
    setSessionId() {}
    setVpaidAllowed() {}
    setVpaidMode() {}

    // https://github.com/uBlockOrigin/uBlock-issues/issues/2265#issuecomment-1637094149
    getDisableFlashAds() {
    }
    setDisableFlashAds() {
    }
  }
  ImaSdkSettings.CompanionBackfillMode = {
    ALWAYS: "always",
    ON_MASTER_AD: "on_master_ad",
  };
  ImaSdkSettings.VpaidMode = {
    DISABLED: 0,
    ENABLED: 1,
    INSECURE: 2,
  };

  class EventHandler {
    constructor() {
      this.listeners = new Map();
    }

    _dispatch(e) {
      let listeners = this.listeners.get(e.type);
      listeners = listeners ? Array.from(listeners.values()) : [];
      for (const listener of listeners) {
        try {
          listener(e);
        } catch (r) {
          console.error(r);
        }
      }
    }

    addEventListener(types, c, options, context) {
      if (!Array.isArray(types)) {
        types = [types];
      }

      for (const t of types) {
        if (!this.listeners.has(t)) {
          this.listeners.set(t, new Map());
        }
        this.listeners.get(t).set(c, c.bind(context || this));
      }
    }

    removeEventListener(types, c) {
      if (!Array.isArray(types)) {
        types = [types];
      }

      for (const t of types) {
        const typeSet = this.listeners.get(t);
        if (typeSet) {
          typeSet.delete(c);
        }
      }
    }
  }

  class AdsLoader extends EventHandler {
    constructor() {
      super();
      this.settings = new ImaSdkSettings();
    }
    contentComplete() {}
    destroy() {}
    getSettings() {
      return this.settings;
    }
    getVersion() {
      return VERSION;
    }
    requestAds(_r, _c) {
      requestAnimationFrame(() => {
        const { ADS_MANAGER_LOADED } = AdsManagerLoadedEvent.Type;
        const event = new ima.AdsManagerLoadedEvent(ADS_MANAGER_LOADED, _r, _c);
        this._dispatch(event);
      });
      const error = new ima.AdError(
        "adPlayError",
        1205, 1205,
        "The browser prevented playback initiated without user interaction.",
        _r, _c
      );
      requestAnimationFrame( () => {
        this._dispatch(new ima.AdErrorEvent(error));
      });
    }
  }

  class AdsManager extends EventHandler {
    constructor() {
      super();
      this.volume = 1;
      this._enablePreloading = false;
    }
    collapse() {}
    configureAdsManager() {}
    destroy() {}
    discardAdBreak() {}
    expand() {}
    focus() {}
    getAdSkippableState() {
      return false;
    }
    getCuePoints() {
      return [0];
    }
    getCurrentAd() {
      return currentAd;
    }
    getCurrentAdCuePoints() {
      return [];
    }
    getRemainingTime() {
      return 0;
    }
    getVolume() {
      return this.volume;
    }
    init() {
      if (this._enablePreloading) {
        this._dispatch(new ima.AdEvent(AdEvent.Type.LOADED));
      }
    }
    isCustomClickTrackingUsed() {
      return false;
    }
    isCustomPlaybackUsed() {
      return false;
    }
    pause() {}
    requestNextAdBreak() {}
    resize() {}
    resume() {}
    setVolume(v) {
      this.volume = v;
    }
    skip() {}
    start() {
      requestAnimationFrame(() => {
        for (const type of [
          AdEvent.Type.LOADED,
          AdEvent.Type.STARTED,
          AdEvent.Type.CONTENT_PAUSE_REQUESTED,
          AdEvent.Type.AD_BUFFERING,
          AdEvent.Type.FIRST_QUARTILE,
          AdEvent.Type.MIDPOINT,
          AdEvent.Type.THIRD_QUARTILE,
          AdEvent.Type.COMPLETE,
          AdEvent.Type.ALL_ADS_COMPLETED,
          AdEvent.Type.CONTENT_RESUME_REQUESTED,
        ]) {
          try {
            this._dispatch(new ima.AdEvent(type));
          } catch (e) {
            console.error(e);
          }
        }
      });
    }
    stop() {}
    updateAdsRenderingSettings() {}
  }

  class AdsRenderingSettings {}

  class AdsRequest {
    setAdWillAutoPlay() {}
    setAdWillPlayMuted() {}
    setContinuousPlayback() {}
  }

  class AdPodInfo {
    getAdPosition() {
      return 1;
    }
    getIsBumper() {
      return false;
    }
    getMaxDuration() {
      return -1;
    }
    getPodIndex() {
      return 1;
    }
    getTimeOffset() {
      return 0;
    }
    getTotalAds() {
      return 1;
    }
  }

  class Ad {
    constructor() {
      this._pi = new AdPodInfo();
    }
    getAdId() {
      return "";
    }
    getAdPodInfo() {
      return this._pi;
    }
    getAdSystem() {
      return "";
    }
    getAdvertiserName() {
      return "";
    }
    getApiFramework() {
      return null;
    }
    getCompanionAds() {
      return [];
    }
    getContentType() {
      return "";
    }
    getCreativeAdId() {
      return "";
    }
    getCreativeId() {
      return "";
    }
    getDealId() {
      return "";
    }
    getDescription() {
      return "";
    }
    getDuration() {
      return 8.5;
    }
    getHeight() {
      return 0;
    }
    getMediaUrl() {
      return null;
    }
    getMinSuggestedDuration() {
      return -2;
    }
    getSkipTimeOffset() {
      return -1;
    }
    getSurveyUrl() {
      return null;
    }
    getTitle() {
      return "";
    }
    getTraffickingParameters() {
      return {};
    }
    getTraffickingParametersString() {
      return "";
    }
    getUiElements() {
      return [""];
    }
    getUniversalAdIdRegistry() {
      return "unknown";
    }
    getUniversalAdIds() {
      return [new UniversalAdIdInfo()];
    }
    getUniversalAdIdValue() {
      return "unknown";
    }
    getVastMediaBitrate() {
      return 0;
    }
    getVastMediaHeight() {
      return 0;
    }
    getVastMediaWidth() {
      return 0;
    }
    getWidth() {
      return 0;
    }
    getWrapperAdIds() {
      return [""];
    }
    getWrapperAdSystems() {
      return [""];
    }
    getWrapperCreativeIds() {
      return [""];
    }
    isLinear() {
      return true;
    }
    isSkippable() {
      return true;
    }
  }

  class CompanionAd {
    getAdSlotId() {
      return "";
    }
    getContent() {
      return "";
    }
    getContentType() {
      return "";
    }
    getHeight() {
      return 1;
    }
    getWidth() {
      return 1;
    }
  }

  class AdError {
    constructor(type, code, vast, message, request, context) {
      this.errorCode = code;
      this.message = message;
      this.type = type;
      this.adsRequest = request;
      this.userRequestContext = context;
      this.vastErrorCode = vast;
    }
    getErrorCode() {
      return this.errorCode;
    }
    getInnerError() {
        return null;
    }
    getMessage() {
      return this.message;
    }
    getType() {
      return this.type;
    }
    getVastErrorCode() {
      return this.vastErrorCode;
    }
    toString() {
      return `AdError ${this.errorCode}: ${this.message}`;
    }
  }
  AdError.ErrorCode = {};
  AdError.Type = {};

  const isEngadget = () => {
    try {
      for (const ctx of Object.values(window.vidible._getContexts())) {
        const player = ctx.getPlayer();
        if (!player) { continue;}
        const div = player.div;
        if (!div) { continue; }
        if (div.innerHTML.includes("www.engadget.com")) {
          return true;
        }
      }
    } catch {
    }
    return false;
  };

  const currentAd = isEngadget() ? undefined : new Ad();

  class AdEvent {
    constructor(type) {
      this.type = type;
    }
    getAd() {
      return currentAd;
    }
    getAdData() {
      return {};
    }
  }
  AdEvent.Type = {
    AD_BREAK_READY: "adBreakReady",
    AD_BUFFERING: "adBuffering",
    AD_CAN_PLAY: "adCanPlay",
    AD_METADATA: "adMetadata",
    AD_PROGRESS: "adProgress",
    ALL_ADS_COMPLETED: "allAdsCompleted",
    CLICK: "click",
    COMPLETE: "complete",
    CONTENT_PAUSE_REQUESTED: "contentPauseRequested",
    CONTENT_RESUME_REQUESTED: "contentResumeRequested",
    DURATION_CHANGE: "durationChange",
    EXPANDED_CHANGED: "expandedChanged",
    FIRST_QUARTILE: "firstQuartile",
    IMPRESSION: "impression",
    INTERACTION: "interaction",
    LINEAR_CHANGE: "linearChange",
    LINEAR_CHANGED: "linearChanged",
    LOADED: "loaded",
    LOG: "log",
    MIDPOINT: "midpoint",
    PAUSED: "pause",
    RESUMED: "resume",
    SKIPPABLE_STATE_CHANGED: "skippableStateChanged",
    SKIPPED: "skip",
    STARTED: "start",
    THIRD_QUARTILE: "thirdQuartile",
    USER_CLOSE: "userClose",
    VIDEO_CLICKED: "videoClicked",
    VIDEO_ICON_CLICKED: "videoIconClicked",
    VIEWABLE_IMPRESSION: "viewable_impression",
    VOLUME_CHANGED: "volumeChange",
    VOLUME_MUTED: "mute",
  };

  class AdErrorEvent {
    constructor(error) {
      this.type = "adError";
      this.error = error;
    }
    getError() {
      return this.error;
    }
    getUserRequestContext() {
      return this.error?.userRequestContext || {};
    }
  }
  AdErrorEvent.Type = {
    AD_ERROR: "adError",
  };

  const manager = new AdsManager();

  class AdsManagerLoadedEvent {
    constructor(type, request, context) {
      this.type = type;
      this.adsRequest = request;
      this.userRequestContext = context;
    }
    getAdsManager(c, settings) {
      if (settings && settings.enablePreloading) {
        manager._enablePreloading = true;
      }
      return manager;
    }
    getUserRequestContext() {
      return this.userRequestContext || {};
    }
  }
  AdsManagerLoadedEvent.Type = {
    ADS_MANAGER_LOADED: "adsManagerLoaded",
  };

  class CustomContentLoadedEvent {}
  CustomContentLoadedEvent.Type = {
    CUSTOM_CONTENT_LOADED: "deprecated-event",
  };

  class CompanionAdSelectionSettings {}
  CompanionAdSelectionSettings.CreativeType = {
    ALL: "All",
    FLASH: "Flash",
    IMAGE: "Image",
  };
  CompanionAdSelectionSettings.ResourceType = {
    ALL: "All",
    HTML: "Html",
    IFRAME: "IFrame",
    STATIC: "Static",
  };
  CompanionAdSelectionSettings.SizeCriteria = {
    IGNORE: "IgnoreSize",
    SELECT_EXACT_MATCH: "SelectExactMatch",
    SELECT_NEAR_MATCH: "SelectNearMatch",
  };

  class AdCuePoints {
    getCuePoints() {
      return [];
    }
  }

  class AdProgressData {}

  class UniversalAdIdInfo {
    getAdIdRegistry() {
      return "";
    }
    getAdIdValue() {
      return "";
    }
  }

  Object.assign(ima, {
    AdCuePoints,
    AdDisplayContainer,
    AdError,
    AdErrorEvent,
    AdEvent,
    AdPodInfo,
    AdProgressData,
    AdsLoader,
    AdsManager: manager,
    AdsManagerLoadedEvent,
    AdsRenderingSettings,
    AdsRequest,
    CompanionAd,
    CompanionAdSelectionSettings,
    CustomContentLoadedEvent,
    gptProxyInstance: {},
    ImaSdkSettings,
    OmidAccessMode: {
      DOMAIN: "domain",
      FULL: "full",
      LIMITED: "limited",
    },
    OmidVerificationVendor: {
      1: "OTHER",
      2: "GOOGLE",
      GOOGLE: 2,
      OTHER: 1
    },
    settings: new ImaSdkSettings(),
    UiElements: {
      AD_ATTRIBUTION: "adAttribution",
      COUNTDOWN: "countdown",
    },
    UniversalAdIdInfo,
    VERSION,
    ViewMode: {
      FULLSCREEN: "fullscreen",
      NORMAL: "normal",
    },
  });

  if (!window.google) {
    window.google = {};
  }

  window.google.ima = ima;
}
}

function zeta_935928a8be3d48f9aeacffba4c1dcc66() { // nobab2.js
(function() {
    'use strict';
    const script = document.currentScript;
    if ( script === null ) { return; }
    const src = script.src;
    if ( typeof src !== 'string' ) { return; }
    // The scriplet is meant to act ONLY when it's being used as a redirection
    // for specific domains.
    const re = new RegExp(
        '^https?://[\\w-]+\\.(' +
        [
            'adclixx\\.net',
            'adnetasia\\.com',
            'adtrackers\\.net',
            'bannertrack\\.net',
        ].join('|') +
        ')/.'
    );
    if ( re.test(src) === false ) { return; }
    window.nH7eXzOsG = 858;
})();
}

function zeta_237e7b4f9b14475391de1e1a69a9c23b() { // noeval.js
(function() {
    'use strict';
    const log = console.log.bind(console);
    window.eval = new Proxy(window.eval, {          // jshint ignore: line
        apply: function(target, thisArg, args) {
            log(`Document tried to eval... ${args[0]}\n`);
        }
    });
})();
}

function zeta_987f297beb9c41fa82b6064f972fce8b() { // nofab.js
(function() {
    'use strict';
    const noopfn = function() {
    };
    const Fab = function() {};
    Fab.prototype.check = noopfn;
    Fab.prototype.clearEvent = noopfn;
    Fab.prototype.emitEvent = noopfn;
    Fab.prototype.on = function(a, b) {
        if ( !a ) { b(); }
        return this;
    };
    Fab.prototype.onDetected = function() {
        return this;
    };
    Fab.prototype.onNotDetected = function(a) {
        a();
        return this;
    };
    Fab.prototype.setOption = noopfn;
    Fab.prototype.options = {
        set: noopfn,
        get: noopfn,
    };
    const fab = new Fab();
    const getSetFab = {
        get: function() { return Fab; },
        set: function() {}
    };
    const getsetfab = {
        get: function() { return fab; },
        set: function() {}
    };
    if ( window.hasOwnProperty('FuckAdBlock') ) { window.FuckAdBlock = Fab; }
    else { Object.defineProperty(window, 'FuckAdBlock', getSetFab); }
    if ( window.hasOwnProperty('BlockAdBlock') ) { window.BlockAdBlock = Fab; }
    else { Object.defineProperty(window, 'BlockAdBlock', getSetFab); }
    if ( window.hasOwnProperty('SniffAdBlock') ) { window.SniffAdBlock = Fab; }
    else { Object.defineProperty(window, 'SniffAdBlock', getSetFab); }
    if ( window.hasOwnProperty('fuckAdBlock') ) { window.fuckAdBlock = fab; }
    else { Object.defineProperty(window, 'fuckAdBlock', getsetfab); }
    if ( window.hasOwnProperty('blockAdBlock') ) { window.blockAdBlock = fab; }
    else { Object.defineProperty(window, 'blockAdBlock', getsetfab); }
    if ( window.hasOwnProperty('sniffAdBlock') ) { window.sniffAdBlock = fab; }
    else { Object.defineProperty(window, 'sniffAdBlock', getsetfab); }
})();
}

function zeta_06cdb30d2d954b98bb18543339bc1be5() { // popads-dummy.js
(function() {
    'use strict';
    delete window.PopAds;
    delete window.popns;
    Object.defineProperties(window, {
        PopAds: { value: {} },
        popns: { value: {} }
    });
})();
}

/******************************************************************************/

scriptletGlobals.origins = (( ) => {
    const docloc = document.location;
    const origins = [{ origin: docloc.origin, path: docloc.pathname }];
    if ( docloc.ancestorOrigins?.length ) {
        const topOrigin = docloc.ancestorOrigins[docloc.ancestorOrigins.length-1];
        if ( topOrigin !== 'null' ) {
            origins.push({ origin: topOrigin });
        } else if ( scriptletGlobals.topOrigin ) {
            origins.push({ origin: scriptletGlobals.topOrigin });
        }
    }
    const out = [];
    for ( let i = 0; i < origins.length; i++ ) {
        const { origin, path } = origins[i];
        const beg = origin.indexOf('://') + 3;
        if ( beg === 2 ) { continue; }
        const end = origin.indexOf(':', beg);
        const hn = origin.slice(beg, end > 0 ? end : undefined);
        if ( hn.length === 0 ) { continue; }
        const hns = [ hn ];
        for ( let pos = 0; ; ) {
            pos = hn.indexOf('.', pos) + 1;
            if ( pos === 0 ) { break; }
            hns.push(hn.slice(pos));
        }
        hns.push('*');
        const ens = [];
        for ( let hn of hns ) {
            for (;;) {
                const pos = hn.lastIndexOf('.');
                if ( pos === -1 ) { break; }
                hn = hn.slice(0, pos);
                ens.push(`${hn}.*`);
            }
        }
        ens.sort((a, b) => {
            const d = b.length - a.length;
            if ( d !== 0 ) { return d; }
            return a > b ? -1 : 1;
        });
        out.push({ hns, ens, path, i });
    }
    return out;
})();

scriptletGlobals.functionRefs = /* 59 */ [trustedEditInboundObject,adjustSetTimeout,jsonPruneFetchResponse,jsonPruneXhrResponse,trustedReplaceXhrResponse,trustedReplaceFetchResponse,trustedPreventDomBypass,jsonPrune,jsonEdit,jsonlEditXhrResponse,noWindowOpenIf,setConstant,abortCurrentScript,preventXhr,preventSetTimeout,preventFetch,trustedReplaceArgument,abortOnPropertyRead,removeAttr,trustedOverrideElementMethod,trustedReplaceOutboundText,trustedSuppressNativeMethod,preventAddEventListener,abortOnStackTrace,abortOnPropertyWrite,trustedPreventFetch,trustedPreventXhr,adjustSetInterval,preventSetInterval,zeta_af9c179da64340538f97bfdef53330ef,trustedSetConstant,jsonEditFetchResponse,zeta_237e7b4f9b14475391de1e1a69a9c23b,noWebrtc,zeta_987f297beb9c41fa82b6064f972fce8b,zeta_06cdb30d2d954b98bb18543339bc1be5,preventRequestAnimationFrame,noEvalIf,preventBab,disableNewtabLinks,trustedJsonEditFetchResponse,preventInnerHTML,editObjectOnSetter,trustedJsonEdit,trustedJsonEditXhrResponse,preventClipboardWrite,jsonEditXhrResponse,xmlPrune,m3uPrune,spoofCSS,zeta_afa6fe7254a74d41ab0cbdedf271288a,alertBuster,preventCanvas,mpegdashPrune,jsonEditFetchRequest,proxyApplyConfig,jsonlEditFetchResponse,evaldataPrune,zeta_935928a8be3d48f9aeacffba4c1dcc66];

/******************************************************************************/

// End of local scope
})("e0f2eae4-d8e3-4584-98d4-c8cbed04882a");

void 0;

/*******************************************************************************

    uBlock Origin Lite - a comprehensive, MV3-compliant content blocker
    Copyright (C) 2014-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock

*/

// ruleset: ublock-filters

// Important!
// Isolate from global scope

// Start of local scope
(function uBOL_scriptlets($SECRET_ID$) {

/******************************************************************************/

const scriptletGlobals = self[$SECRET_ID$];

if ( scriptletGlobals.origins.length === 0 ) { return; }

/******************************************************************************/

const $hasHostnames$ = true;
const $hasEntities$ = true;
const $hasAncestors$ = true;
const $hasRegexes$ = true;

/******************************************************************************/

const todo = new Set();

if ( $hasHostnames$ ) {
    const scriptletHostnames = /* 13440 */ ["*","edu","g.pl","j.gs","s.to","3sk.*","asd.*","bc.vc","br.de","bs.to","clk.*","di.fm","fc.lc","fr.de","fzm.*","g3g.*","gmx.*","hqq.*","kat.*","lz.de","m4u.*","mt.de","nn.de","nw.de","o2.pl","ok.ru","op.gg","ouo.*","oxy.*","pnd.*","qmh.*","rp5.*","sh.st","sn.at","th.gl","tpb.*","tu.no","tz.de","ur.ly","vev.*","vz.lt","wa.de","wn.de","wp.de","wp.pl","wr.de","x.com","ytc.*","yts.*","za.gl","ze.tt","00m.in","1hd.to","2ddl.*","33sk.*","4br.me","4j.com","538.nl","9tsu.*","a8ix.*","agf.nl","aii.sh","al.com","as.com","av01.*","bab.la","bbf.lt","bcvc.*","bde4.*","btdb.*","btv.bg","c2g.at","cap3.*","cbc.ca","crn.pl","cum.st","djs.sk","dlhd.*","dna.fr","dnn.de","dodz.*","dood.*","ebay.*","edu.cn","eio.io","epe.es","ettv.*","ew.com","exe.io","eztv.*","fbgo.*","fnp.de","ft.com","geo.de","geo.fr","goo.st","gra.pl","haz.de","hd21.*","hdss.*","hna.de","iir.ai","iiv.pl","imx.to","ioe.vn","jav.re","jav.sb","jav.si","javx.*","kaa.lt","kaa.mx","kat2.*","kio.ac","kkat.*","kmo.to","la7.it","lne.es","lnk.lt","lvz.de","m5g.it","mel.fm","met.bz","mexa.*","mmm.dk","mtv.fi","nj.com","nnn.de","nos.nl","now.gg","now.us","noz.de","npo.nl","nrz.de","nto.pl","ntv.cx","och.to","oii.io","oii.la","ok.xxx","oke.io","oko.sh","ovid.*","pahe.*","pe.com","pnn.de","poop.*","qub.ca","ran.de","rgb.vn","rgl.vn","rtl.de","rtv.de","s.to>>","sab.bz","sfr.fr","shz.de","srt.am","svz.de","t3.com","tek.no","tf1.fr","tfp.is","tgc.li","tii.la","tio.ch","top.gg","tpi.li","tv2.no","tvn.pl","tvtv.*","txxx.*","uii.io","upns.*","vido.*","vip.de","vod.pl","voe.sx","vox.de","vsd.fr","waaw.*","waz.de","wco.tv","web.de","xnxx.*","xup.in","xxnx.*","yts2.*","zoro.*","zovo.*","0xxx.ws","10gb.vn","1337x.*","1377x.*","1ink.cc","24pdd.*","5278.cc","5play.*","7mmtv.*","7xm.xyz","8tm.net","a-ha.io","adn.com","adsh.cc","adsrt.*","adsy.pw","adyou.*","ahri8.*","ak4eg.*","akoam.*","akw.cam","akwam.*","an1.com","an1me.*","app.com","arbsd.*","atdhe.*","atv.com","babla.*","bbc.com","bgr.com","bgsi.gg","bhg.com","bild.de","biqle.*","bol.com","brew.sh","bunkr.*","car.com","cbox.ws","cbr.com","cbs.com","chip.de","cine.to","clik.pw","cnn.com","comix.*","crn.com","csst.at","ctrlv.*","dbna.de","dciuu.*","deco.fr","delo.bg","dict.cc","digi.no","dirp.me","dlhd.sx","dnj.com","docer.*","doods.*","doood.*","duck.ai","elixx.*","enit.in","eska.pl","exe.app","exey.io","f6s.com","fakt.pl","faz.net","ffcv.es","filmy.*","fomo.id","fox.com","fpo.xxx","gala.de","gala.fr","gats.io","gdtot.*","giga.de","gk24.pl","gntai.*","gnula.*","goku.sx","gotxx.*","govid.*","gp24.pl","grid.id","gs24.pl","gsurl.*","haps.pl","hdvid.*","hdzog.*","igram.*","inc.com","inra.bg","itv.com","j5z.xyz","javhd.*","jizz.us","jmty.jp","joyn.at","joyn.ch","joyn.de","jpg2.su","jpg6.su","k1nk.co","k511.me","kaas.ro","kfc.com","khsm.io","kijk.nl","kino.de","kinox.*","kinoz.*","koyso.*","ksl.com","ksta.de","lato.sx","laut.de","leak.sx","link.tl","linkz.*","linx.cc","litv.tv","lnbz.la","lnk2.cc","logi.im","lulu.st","m4uhd.*","mail.de","mdn.lol","mega.nz","mlb.com","mlfbd.*","mlsbd.*","mlwbd.*","moin.de","mopo.de","more.tv","moto.it","moto.pl","movi.pk","mtv.com","myegy.*","n-tv.de","nba.com","nbc.com","netu.ac","news.at","news.bg","news.de","nfl.com","nmac.to","noxx.to","ntvs.cx","nuvid.*","odum.cl","oe24.at","oggi.it","oload.*","omo.dev","onle.co","onvid.*","opvid.*","oxy.edu","oyohd.*","pelix.*","pes6.es","pfps.gg","pngs.gg","pnj.com","pobre.*","prad.de","qmh.sex","rabo.no","rat.xxx","raw18.*","rgj.com","rmcmv.*","ros.org","sat1.de","sbot.cf","seehd.*","send.cm","sextb.*","sflix.*","sixx.de","sms24.*","songs.*","spy.com","stape.*","stfly.*","swfr.tv","szbz.de","tj.news","tlin.me","tr.link","ttks.tw","tuba.pl","tube8.*","tune.pk","tvhay.*","tvply.*","tvtv.ca","tvtv.us","u.co.uk","ujav.me","uns.bio","upi.com","upn.one","upvid.*","vcp.xxx","veev.to","vidd.se","vidhd.*","vidoo.*","vidop.*","vids.st","vidup.*","vipr.im","viu.com","vix.com","viz.com","vkmp3.*","vods.tv","vox.com","vpro.nl","vsrc.su","vudeo.*","waaaw.*","waaw1.*","welt.de","wgod.co","wiwo.de","wwd.com","xtits.*","ydr.com","yiv.com","ymix.to","yomi.to","yout.pw","ytmp3.*","zeit.de","zeiz.me","zien.pl","0deh.com","123mkv.*","15min.lt","18jav.tv","1flix.to","1mov.lol","20min.ch","2embed.*","2ix2.com","2tencb.*","3prn.com","4anime.*","4khd.com","519.best","58n1.com","7mmtv.sx","85po.com","9gag.com","9mod.com","9n8o.com","9xflix.*","a2zapk.*","aalah.me","actvid.*","adbull.*","adeth.cc","adfloz.*","adfoc.us","adsup.lk","aetv.com","afly.pro","agefi.fr","al4a.com","alpin.de","amazon.*","anigo.to","anoboy.*","arcor.de","ariva.de","asd.pics","asiaon.*","atxtv.co","auone.jp","ayo24.id","azsoft.*","babia.to","bbw6.com","bdiptv.*","bdix.app","bif24.pl","bigfm.de","bilan.ch","bing.com","binged.*","bjhub.me","blick.ch","blick.de","bloxd.io","bmovie.*","bombuj.*","booru.eu","brato.bg","brevi.eu","bsky.app","bunkr.la","bunkrr.*","bzzhr.co","bzzhr.to","canna.to","capshd.*","cataz.to","cgaa.org","chd4.com","cima4u.*","cineb.gg","cineb.rs","cinen9.*","citi.com","clk.asia","cnbc.com","cnet.com","comix.li","comix.st","comix.to","comix.ws","crichd.*","crone.es","cuse.com","cwtv.com","cybar.to","cykf.net","danet.vn","dazn.com","dbna.com","deano.me","deno.com","dewimg.*","dfiles.*","dlhd.*>>","doods.to","doodss.*","dooood.*","dosya.co","duden.de","dump.xxx","ecac.org","eee1.lat","egolf.jp","eldia.es","emoji.gg","ervik.as","espn.com","exeo.app","f75s.com","fastt.gg","fembed.*","files.cx","files.fm","files.im","filma1.*","finya.de","fir3.net","firmy.cz","flixhq.*","fmovie.*","focus.de","friv.com","fupa.net","fxmag.pl","fyxxr.to","fzlink.*","g9r6.com","game8.jp","ganool.*","garaz.cz","gaygo.tv","gdflix.*","ggjav.tv","gload.to","glodls.*","gogohd.*","gokutv.*","gol24.pl","golem.de","gtavi.pl","gusto.at","hackr.io","haho.moe","hd44.com","hd44.net","hdfull.*","heftig.*","heise.de","hidan.co","hidan.sh","hilaw.vn","hk01.com","hltv.org","howdy.id","hoyme.jp","hpjav.in","hqtv.biz","huim.com","hulu.com","hydrax.*","iade.com","ibbs.pro","icelz.to","idnes.cz","imgdew.*","imgsen.*","imgsto.*","imgviu.*","index.hr","instl.sh","isi7.net","its.porn","j91.asia","janjua.*","javgg.me","jmanga.*","jotea.cl","kagane.*","kagi.com","kaido.to","katbay.*","kcra.com","kduk.com","keepv.id","kick.com","kimi.com","kizi.com","kloo.com","km77.com","kmed.com","kmhd.net","kmnt.com","koddo.to","kpnw.com","ktee.com","ktmx.pro","kukaj.io","kukni.to","kwro.com","l8e8.com","l99j.com","la3c.com","lared.cl","lejdd.fr","levif.be","lin-ks.*","link1s.*","linkos.*","live.com","liveon.*","lnk.news","ma-x.org","magesy.*","mail.com","mazpic.*","mcloud.*","mgeko.cc","miro.com","miruro.*","missav.*","mitly.us","mixdrp.*","mixed.de","mkvhub.*","mlsbd.co","mmsbee.*","moms.com","money.bg","money.pl","movidy.*","movs4u.*","mxdrop.*","my1ink.*","my4w.com","myad.biz","mycima.*","n.fcd.su","ncaa.com","net11.cc","newdmn.*","nhl66.ir","nick.com","nohat.cc","nola.com","notube.*","ogario.*","orsm.net","oui.sncf","pa1n.xyz","pahe.ink","pasend.*","payt.com","pctnew.*","piano.io","picks.my","picrok.*","pingit.*","pirate.*","pixlev.*","pluto.tv","plyjam.*","plyvdo.*","pogo.com","pons.com","porn.com","pornid.*","pornx.to","qa2h.com","quins.us","quoka.de","r2sa.net","racaty.*","radio.at","radio.de","radio.dk","radio.es","radio.fr","radio.it","radio.pl","radio.pt","radio.se","ralli.ee","ranoz.gg","rargb.to","rasoi.me","rdxhd1.*","rintor.*","rootz.so","roshy.tv","saint.to","sanet.lc","sanet.st","sb9t.com","sbchip.*","sbflix.*","sbplay.*","sbrulz.*","scmp.com","seeeed.*","self.com","senda.pl","senpa.io","sex3.com","sextb.cc","sexvid.*","shopr.tv","shtab.su","shtms.co","shush.se","sj-r.com","slant.co","sms24.me","so1.asia","splay.id","sport.de","sport.es","sport.pl","spox.com","sptfy.be","stern.de","stfly.me","strtpe.*","svapo.it","swdw.net","swzz.xyz","sxsw.com","sxyprn.*","t20cup.*","t7meel.*","tasma.ru","tbib.org","tele5.de","thegay.*","thekat.*","thoptv.*","tirexo.*","tmearn.*","tobys.dk","today.it","toggo.de","tokfm.pl","trakt.tv","trend.at","trrs.pro","tubeon.*","tubidy.*","turbo.cr","turbo.fr","tv.wp.pl","tvepg.eu","tvn24.pl","tvnet.lv","txst.com","udvl.com","uiil.ink","upapk.io","uproxy.*","uqload.*","urbia.de","uvnc.com","v.qq.com","vanime.*","vapley.*","vedbam.*","vedbom.*","vembed.*","venge.io","vibe.com","vid4up.*","vidlo.us","vidlox.*","vidsrc.*","vidup.to","viki.com","vipbox.*","viper.to","viprow.*","virpe.cc","vlive.tv","voe.sx>>","voici.fr","voxfm.pl","vtbe.net","vtmgo.be","vtube.to","vumoo.cc","vxxx.com","wat32.tv","watch.ug","wcofun.*","wcvb.com","webbro.*","weloma.*","wepc.com","wetter.*","wfmz.com","wkyc.com","woman.at","work.ink","wowtv.de","wp.solar","wplink.*","wttw.com","wykop.pl","wyze.com","x1337x.*","xcum.com","xh.video","xo7c.com","xvide.me","xxf.mobi","xxr.mobi","xxu.mobi","y2mate.*","yacht.de","yandex.*","yelp.com","yepi.com","youx.xxx","yporn.tv","yt1s.com","yt5s.com","ytapi.cc","ythd.org","z4h4.com","zbporn.*","zdrz.xyz","zee5.com","zooqle.*","zovo.ink","zshort.*","0vg9r.com","10.com.au","10short.*","123av.com","123link.*","123mf9.my","127.0.0.1","18xxx.xyz","1milf.com","1stream.*","26efp.com","2conv.com","2glho.org","2kmovie.*","2ndrun.tv","3dzip.org","3movs.com","49ers.com","4share.vn","4stream.*","4tube.com","51sec.org","5mgz1.com","5movies.*","5play.app","6jlvu.com","7bit.link","7mm003.cc","7starhd.*","9-gld.net","9anime.pe","9hentai.*","9xbuddy.*","9xmovie.*","a-o.ninja","a2zapk.io","aagag.com","aagmaal.*","abcya.com","acortar.*","adcorto.*","adobe.com","adsfly.in","adshort.*","adurly.cc","aduzz.com","afk.guide","agar.live","ah-me.com","aikatu.jp","airtel.in","alphr.com","ameblo.jp","andyday.*","anidl.org","animekb.*","animesa.*","anitube.*","aniwave.*","anizm.net","apkmb.com","apkmody.*","apl373.me","apl374.me","apl375.me","appdoze.*","apple.com","appvn.com","aram.zone","arc018.to","arcai.com","art19.com","artru.net","asd.homes","astral.sh","atlaq.com","atomohd.*","av1core.*","avtub.*>>","aylink.co","azel.info","azmen.com","azrom.net","azure.com","bakai.org","bashr.run","bdlink.pw","befap.com","bflix.*>>","bhplay.me","bibme.org","bigwarp.*","biqle.com","bitfly.io","bitlk.com","blackd.de","blkom.com","blogk.com","bmovies.*","boerse.de","bolly4u.*","boost.ink","brainly.*","btdig.com","buffed.de","busuu.com","c1z39.com","cambabe.*","cambb.xxx","cambro.io","camcam.cc","camcaps.*","camhub.cc","canela.tv","canoe.com","canva.com","ccurl.net","cda-hd.cc","cdn1.site","cdn77.org","cdrab.com","cfake.com","chatta.it","chess.com","chyoa.com","cinema.de","cinetux.*","cl1ca.com","clamor.pl","claude.ai","clksz.com","cloudy.pk","cmovies.*","colts.com","comunio.*","ctrl.blog","curto.win","cutdl.xyz","cybar.xyz","czxxx.org","d000d.com","d0o0d.com","daddyhd.*","daybuy.tw","dfast.app","dfiles.eu","dflinks.*","dhd24.com","djmaza.my","djstar.in","djx10.org","dlgal.com","do0od.com","do7go.com","dom.wp.pl","domaha.tv","doods.pro","doooood.*","doply.net","dotflix.*","doviz.com","dropmms.*","dropzy.io","drrtyr.mx","drtuber.*","dvdplay.*","dx-tv.com","dz4soft.*","dzapk.com","eater.com","echoes.gr","efukt.com","eg4link.*","egybest.*","egydead.*","eltern.de","embedme.*","embedy.me","embtaku.*","emovies.*","enorme.tv","eodev.com","erogen.su","erome.com","europix.*","evaki.fun","evo.co.uk","exego.app","expres.cz","eyalo.com","f16px.com","f4jav.xyz","fap16.net","fapnado.*","faps.club","fapxl.com","faselhd.*","fast-dl.*","fbsbx.com","fc-lc.com","feet9.com","femina.ch","ffjav.com","fifojik.*","file4go.*","fileq.net","filma24.*","filmex.to","finfang.*","flixhd.cc","flixhq.ru","flixhq.to","flixhub.*","flixtor.*","flvto.biz","fmj.co.uk","fmovies.*","fooak.com","forsal.pl","foundit.*","foxhq.com","freep.com","freewp.io","frembed.*","frprn.com","fshost.me","ftopx.com","ftuapps.*","fuqer.com","furher.in","fx-22.com","gahag.net","gayck.com","gayfor.us","gayxx.net","gazeta.pl","gazeta.ru","gdirect.*","ggjav.com","gifhq.com","giize.com","gitea.com","glodls.to","gm-db.com","gmanga.me","gofile.to","gojo2.com","gomov.bio","gomoviz.*","goplay.ml","goplay.su","gosemut.*","goshow.tv","gototub.*","goved.org","gowyo.com","goyabu.us","gplinks.*","gry.wp.pl","gsdn.live","guum5.com","gvnvh.net","hanime.tv","happi.com","haqem.com","hax.co.id","hd-xxx.me","hdfilme.*","hdgay.net","hdhub4u.*","hdrez.com","hdss-to.*","heavy.com","hellnaw.*","hentai.tv","hh3dhay.*","hhesse.de","hianime.*","hideout.*","hitomi.la","hmt6u.com","hoca6.com","hoerzu.de","hojii.net","hokej.net","hothit.me","hotmovs.*","hugo3c.tw","huyamba.*","hxfile.co","i-bits.io","ibooks.to","icdrama.*","iceporn.*","idpvn.com","ihow.info","ihub.live","ikaza.net","ilinks.in","imeteo.sk","img4fap.*","imgmaze.*","imgrock.*","imgtown.*","imgur.com","imgview.*","imore.com","imslp.org","ingame.de","intest.tv","inwepo.co","iobit.com","iprima.cz","iqiyi.com","ireez.com","isohunt.*","itpro.com","janjua.tv","jappy.com","jasmr.net","javboys.*","javcl.com","javct.net","javdoe.sh","javfor.tv","javfun.me","javhat.tv","javhd.*>>","javmix.tv","javpro.cc","javsub.my","javup.org","javwide.*","javxxx.me","jkanime.*","job.mt.de","job.nw.de","jootc.com","kali.wiki","karwan.tv","katfile.*","keepvid.*","ki24.info","kick4ss.*","kickass.*","kicker.de","kinob.net","kinoger.*","kissjav.*","klmanga.*","koora.vip","krx18.com","kuyhaa.me","kzjou.com","l2db.info","l455o.com","lecker.de","legia.net","lenkino.*","lep.co.uk","lesoir.be","linkfly.*","liveru.sx","ljcam.net","lkc21.net","lnbzi.com","loader.fo","loader.to","localhost","lodynet.*","lohud.com","lookcam.*","lootup.me","los40.com","m.kuku.lu","m1xdrop.*","m4ufree.*","magma.com","magmix.jp","mamadu.pl","mangaku.*","manhwas.*","maniac.de","mapple.tv","marca.com","mavplay.*","mboost.me","mc-at.org","mcrypto.*","mega4up.*","meinvz.eu","merkur.de","messen.de","mfw09.org","mgread.io","mhn.quest","milfnut.*","miniurl.*","mitele.es","mixdrop.*","mkvcage.*","mkvpapa.*","mlbbox.me","mlive.com","mmo69.com","mobile.de","mod18.com","momzr.com","mov2day.*","mp3clan.*","mp3fy.com","mp3spy.cc","mp3y.info","mrgay.com","mrjav.net","multi.xxx","murlok.io","mxcity.mx","myaew.com","mynet.com","mz-web.de","nbabox.co","ncdnstm.*","nekopoi.*","netcine.*","neuna.net","news38.de","nhentai.*","niadd.com","nikke.win","nkiri.com","nknews.jp","notion.so","nowgg.lol","noxx.to>>","nozomi.la","npodoc.nl","nxxn.live","nyaa.land","nydus.org","oatuu.org","obsev.com","ocala.com","ofiii.com","ofppt.net","ohmymag.*","ok-th.com","okanime.*","omavs.com","oosex.net","opjav.com","orunk.com","owlzo.com","oxxfile.*","pahe.plus","palabr.as","palimas.*","pasteit.*","pastes.io","pcwelt.de","pelis28.*","pepar.net","pferde.de","phodoi.vn","phois.pro","picrew.me","pixhost.*","pkembed.*","player.pl","plotek.pl","plylive.*","popjav.in","porn720.*","porner.tv","pornfay.*","pornhat.*","pornhub.*","pornj.com","pornlib.*","porno18.*","porntv.us","pornuj.cz","powvdeo.*","premio.io","profil.at","proton.me","psarips.*","publio.pl","pugam.com","pussy.org","pynck.com","q1003.com","qcheng.cc","qlinks.eu","qoshe.com","quizz.biz","radio.net","rarbg.how","rdembed.*","readm.org","redd.tube","redisex.*","redtube.*","redwap.me","remaxhd.*","rentry.co","rexporn.*","rexxx.org","rfiql.com","ridge.com","rjno1.com","rock.porn","rokni.xyz","rooter.gg","rophimz.*","rphost.in","rshrt.com","ruhr24.de","rytmp3.io","s2dfree.*","saint2.cr","sakana.ai","samfw.com","sat24.com","satdl.com","sbplay2.*","sbplay3.*","sbsun.com","scat.gold","seazon.fr","seelen.io","seexh.com","series9.*","seulink.*","sexmv.com","sexsq.com","sextb.*>>","sextb.net","sezia.com","sflix.pro","shape.com","shlly.com","shmapp.ca","shorten.*","shrdsk.me","shrib.com","shrinke.*","shrtfly.*","skardu.pk","skpb.live","skysetx.*","slate.com","slink.bid","smutr.com","son.co.za","songspk.*","space.com","spcdn.xyz","sport1.de","srnky.com","sssam.com","ssstik.io","staige.tv","stly.link","strms.net","strmup.cc","strmup.to","strmup.ws","strtape.*","study.com","stvid.com","sulasok.*","swame.com","syosetu.*","sythe.org","szene1.at","talaba.su","tamilmv.*","taming.io","tatli.biz","tech5s.co","teensex.*","terabox.*","tfly.link","themw.com","thesun.ie","thgss.com","thothd.to","thothub.*","tinhte.vn","tnp98.xyz","to.com.pl","today.com","todaypk.*","tojav.net","topflix.*","topjav.tv","torlock.*","tpaste.io","tpayr.xyz","tpz6t.com","trutv.com","tubev.sex","tubexo.tv","tukoz.com","turbo1.co","tvguia.es","tvinfo.de","tvlogy.to","tvporn.cc","twitch.tv","txori.com","txxx.asia","ucptt.com","ufacw.com","uflash.tv","ujszo.com","unicum.de","upbam.org","upbolt.to","upfiles.*","upiapi.in","uplod.net","uporn.icu","upornia.*","uppit.com","uproxy2.*","upxin.net","upzone.cc","uqload.co","urlcero.*","ustream.*","uxjvp.pro","v1kkm.com","vdtgr.com","vebo1.com","veedi.com","venmo.com","vg247.com","vid2faf.*","vidara.so","vidara.to","vidbm.com","vidbox.ac","vidbox.vc","vide0.net","videobb.*","vidfast.*","vidmoly.*","vidneo.cc","vidnest.*","vidplay.*","vidzy.org","vienna.at","vimeo.com","vinaurl.*","vinovo.to","vipurl.in","vladan.fr","vnuki.net","vogue.com","voodc.com","vplink.in","vsembed.*","vtlinks.*","vttpi.com","vvid30c.*","vvvvid.it","w3cub.com","webex.com","webmaal.*","webtor.io","wecast.to","wetter.de","wildwap.*","winporn.*","wiour.com","wired.com","woiden.id","world4.eu","wpteq.org","wvt24.top","www.wp.pl","x-tg.tube","xbaaz.com","xbabe.com","xca.cymru","xcafe.com","xcity.org","xcoic.com","xcums.com","xecce.com","xexle.com","xfeed.com","xhand.com","xhbig.com","xmovies.*","xpaja.net","xtapes.me","xvideos.*","xxxhub.cc","xxxxxx.hu","y2down.cc","yahoo.com","yeptube.*","yeshd.net","yjiur.xyz","ymovies.*","youku.com","younetu.*","youporn.*","yt2mp3s.*","ytmp3s.nu","ytpng.net","ytsaver.*","yu2be.com","yufap.com","zataz.com","zdnet.com","zedge.net","zefoy.com","zhihu.com","zojav.com","zokaj.com","zokaj.net","zovo2.top","zrozz.com","0gomovie.*","1000rr.net","10starhd.*","123anime.*","123chill.*","13tv.co.il","141jav.com","18tube.sex","1apple.xyz","1bit.space","1kmovies.*","1link.club","1stream.eu","1tamilmv.*","1todaypk.*","2the.space","2umovies.*","3dzip.info","3hiidude.*","3kmovies.*","3xyaoi.com","4-liga.com","444.coffee","4kporn.xxx","4porn4.com","4tests.com","4tube.live","5ggyan.com","5xmovies.*","720pflix.*","8boobs.com","8muses.xxx","8phim1.net","8xmovies.*","91porn.com","96ar.com>>","9908ww.com","9anime.vip","9animes.ru","9kmovies.*","9monate.de","9xmovies.*","9xupload.*","a1movies.*","acefile.co","acortalo.*","adshnk.com","adslink.pw","advtpe.com","aeonax.com","aether.mom","afdah2.com","akmcloud.*","all3do.com","allfeeds.*","alphatv.gr","amboss.com","ameede.com","amindi.org","anchira.to","andani.net","anifast.co","anime4up.*","animedb.in","animeflv.*","animesup.*","animetak.*","animez.org","anitube.us","aniwatch.*","aniwave.uk","anobii.com","anodee.com","anon-v.com","anroll.net","ansuko.net","antenne.de","anysex.com","apkhex.com","apkmaven.*","apkmody.io","arabseed.*","archive.fo","archive.is","archive.li","archive.md","archive.ph","archive.vn","arcjav.com","areadvd.de","aruble.net","aryplus.tv","asiansex.*","asiaon.top","asmroger.*","ate9ni.com","atishmkv.*","atomixhq.*","atomtt.com","av01.media","avtub.cx>>","awpd24.com","axporn.com","ayuka.link","aznude.com","babeporn.*","baikin.net","bakotv.com","balbums.st","bandle.app","bang14.com","bayimg.com","bblink.com","bdjobs.com","bdokan.com","bdsmx.tube","bdupload.*","beatree.cn","beeg.party","beeimg.com","bembed.net","bestcam.tv","bigten.org","bildirim.*","bloooog.it","bnnvara.nl","boards.net","boombj.com","borwap.xxx","bos21.site","boyfuck.me","brd.edu.pl","brian70.tw","brides.com","brillen.de","brmovies.*","brstej.com","btvplus.bg","buders.com","byrdie.com","bztube.com","caller.com","calvyn.com","camfox.com","camseek.tv","canada.com","capital.de","capital.fr","cashkar.in","cavallo.de","cboard.net","cdn256.xyz","ceesty.com","cekip.site","cerdas.com","cgtips.org","chad.co.uk","chamsko.pl","chiefs.com","chrome.com","ciberdvd.*","cimanow.cc","cinehd.app","cinemar.cc","cityam.com","citynow.it","ckxsfm.com","claude.com","cluset.com","codare.fun","code.world","cola16.app","colearn.id","comtasq.ca","connect.de","cookni.net","costco.com","cpscan.xyz","creatur.io","cricfree.*","cricfy.net","crictime.*","crohasit.*","csrevo.com","cuatro.com","cubshq.com","cuckold.it","cuevana.is","cuevana3.*","cuttty.com","cwseed.com","d0000d.com","deezer.com","depedlps.*","desiflix.*","desihub.sh","desimms.co","desired.de","destyy.com","dev2qa.com","dfbplay.tv","diaobe.net","dilar.tube","disqus.com","djamix.net","djxmaza.in","dloady.com","dnevnik.hr","do-xxx.com","dogecoin.*","dojing.net","domahi.net","donk69.com","doodle.com","dorkly.com","downev.com","dpstream.*","drakkar.st","drivebot.*","driveup.in","driving.ca","drphil.com","ds.163.com","dtmaga.com","dvm360.com","dz4up1.com","eadt.co.uk","earncash.*","earnload.*","easysky.in","ebc.com.br","ebony8.com","ebookmed.*","ebuxxx.net","edmdls.com","egyup.live","elmundo.es","embedv.net","emsnow.com","emurom.net","epainfo.pl","eplayvid.*","eplsite.uk","erofus.com","erotom.com","eroxia.com","evileaks.*","evojav.pro","ewybory.eu","exeygo.com","express.de","f1livegp.*","f1stream.*","f2movies.*","f4scdn.com","fabmx1.com","fakaza.com","fake-it.ws","falpus.com","familie.de","fandom.com","fapcat.com","fapdig.com","fapeza.com","fapset.com","faqwiki.us","fastly.net","fautsy.com","fboxtv.com","fbstream.*","festyy.com","ffmovies.*","fhedits.in","fikfak.net","fikiri.net","fikper.com","filedown.*","filemoon.*","fileone.tv","filesq.net","filester.*","film.wp.pl","film1k.com","filmi7.net","filmo.to>>","filmovi.ws","filmweb.pl","filmyfly.*","filmygod.*","filmyhit.*","filmypur.*","filmywap.*","finanzen.*","fitbook.de","flickr.com","flixbaba.*","flixhub.co","flybid.net","fmembed.cc","forgee.xyz","formel1.de","foxnxx.com","freeload.*","freenet.de","freevpn.us","friars.com","frogogo.ru","fsplayer.*","fstore.biz","fuckdy.com","fullreal.*","fulltube.*","fullxh.com","funzen.net","fuxnxx.com","fxporn69.*","fzmovies.*","gadgets.es","game5s.com","gamenv.net","gamepro.de","gamezop.io","gatcha.org","gawbne.com","gaydam.net","gcinee.com","gcloud.cfd","gdfile.org","gdmax.site","gdplayer.*","gentside.*","gestyy.com","getnews.jp","giants.com","gifans.com","giff.cloud","gigaho.com","github.com","gitlab.com","givee.club","gkbooks.in","gkgsca.com","gleaks.pro","gledaitv.*","gmenhq.com","gnomio.com","go.tlc.com","gochyu.com","goduke.com","goeags.com","goegoe.net","goerie.com","gofilmes.*","goflix.sbs","gogatv.net","gogoplay.*","gogriz.com","gomovies.*","goodto.com","google.com","gopack.com","gostream.*","goutsa.com","gozags.com","gozips.com","gplinks.co","grasta.net","gtaall.com","gunauc.net","haddoz.net","hamburg.de","hamzag.com","hanauer.de","hanime.xxx","hao123.com","hardsex.cc","hartico.tv","haustec.de","haxina.com","hbomax.com","hcbdsm.com","hclips.com","hd-tch.com","hdfriday.*","hdporn.net","hdtoday.cc","hdzone.org","health.com","hechos.net","hentaihd.*","hentaisd.*","hextank.io","hhkungfu.*","hianime.to","himovies.*","hitprn.com","hivelr.com","hl-live.de","hoca4u.xyz","hochi.news","hostxy.com","hotmasti.*","hotovs.com","house.porn","how2pc.com","howifx.com","hqbang.com","huavod.com","huavod.net","huavod.top","hub2tv.com","hubcdn.vip","hubdrive.*","huoqwk.com","hydracdn.*","icegame.ro","iceporn.tv","idevice.me","idlixvip.*","igay69.com","illink.net","ilmeteo.it","imag-r.com","imgair.net","imgbox.com","imginn.com","indeed.com","indoav.app","indoav.com","indobo.com","inertz.org","ingles.com","ipamod.com","iplark.com","ironysub.*","isbn.co.in","isgfrm.com","issuya.com","itdmusic.*","iumkit.net","iusm.co.kr","iwcp.co.uk","jakondo.ru","japgay.com","japscan.ws","jav-fun.cc","jav.direct","jav247.top","jav380.com","javbee.vip","javbix.com","javboys.tv","javbull.tv","javdo.cc>>","javembed.*","javfan.one","javfc2.xyz","javhdz.*>>","javhub.net","javhun.com","javlab.net","javmix.app","javmvp.com","javneon.tv","javnew.net","javopen.co","javpan.net","javpas.com","javplay.me","javqis.com","javrip.net","javroi.com","javseen.tv","javsek.net","jnews5.com","joktop.com","joolinks.*","josemo.com","jpgames.de","jpvhub.com","kaamuu.cfd","kaliscan.*","kamelle.de","kaotic.com","kaplog.com","katlinks.*","kedoam.com","kejoam.com","kelaam.com","kendam.com","kenzato.uk","kerapoxy.*","keroseed.*","key-hub.eu","kiaclub.cz","kickass2.*","kickasst.*","kickassz.*","kickbd.org","king-pes.*","kinobox.cz","kinoger.re","kinoger.ru","kinoger.to","kinolab.cc","kjmx.rocks","kkickass.*","klooam.com","klyker.com","kochbar.de","kompas.com","kompiko.pl","kotaku.com","kropic.com","kvador.com","kxbxfm.com","labgame.io","lacrima.jp","larazon.es","lasisa.net","ldnews.com","leakav.com","leeapk.com","leechall.*","leolist.cc","lewd.ninja","lglbmm.com","lidovky.cz","likecs.com","line25.com","link1s.com","linkbin.me","linkpoi.me","linkshub.*","linkskat.*","linksly.co","linkspy.cc","linkz.wiki","liquor.com","listatv.pl","livehere.*","livetvon.*","lollty.pro","lookism.me","lopers.com","love4u.net","loveroms.*","lumens.com","lustich.de","lxmanga.my","m2list.com","macwelt.de","magnetdl.*","mahfda.com","maimuna.ru","maimuna.to","mandai.com","mangago.me","mangaraw.*","manwan.xyz","mascac.org","mat6tube.*","mathdf.com","maths.news","maxicast.*","mdplay.top","medibok.se","megadb.net","megadede.*","megaflix.*","megalink.*","megaup.net","megaxh.com","meltol.net","meong.club","merinfo.se","meteox.com","mhdtvmax.*","miixdrop.*","milfzr.com","mistral.ai","mitaku.net","mixdroop.*","mlbb.space","mma-core.*","mmnm.store","mmopeon.ru","mmtv01.xyz","molotov.tv","mongri.net","motchill.*","moto.wp.pl","movie123.*","movie4me.*","moviegan.*","moviehdf.*","moviemad.*","movies07.*","movies2k.*","movies4u.*","movies7.to","moviflex.*","movix.blog","movix.cash","mozkra.com","mp3cut.net","mp3guild.*","mp3juice.*","mpnnow.com","mreader.co","mrpiracy.*","mtlurb.com","mult34.com","multics.eu","multiup.eu","multiup.io","musichq.cc","my-subs.co","mydaddy.cc","myjest.com","mykhel.com","mylust.com","myplexi.fr","myqqjd.com","myvideo.ge","myviid.com","naasongs.*","nackte.com","naijal.com","nakiny.com","namasce.pl","namemc.com","namiko.net","napmap.net","natalie.mu","natfrp.com","nbabite.to","negumo.com","neonmag.fr","neoteo.com","neowin.net","netfree.cc","newhome.de","newpelis.*","news18.com","newser.com","nexdrive.*","nexttv.com","nflbite.to","ngelag.com","ngomik.net","nhentai.io","nickles.de","ninguno.cc","niyaniya.*","nmovies.cc","noanyi.com","nocfsb.com","nohost.one","nosteam.ro","note1s.com","notube.com","novinky.cz","noz-cdn.de","nsfw247.to","ntucgm.com","nudes7.com","nullpk.com","nuroflix.*","nxbrew.net","nxprime.in","nypost.com","odporn.com","odtmag.com","ofwork.net","ohorse.com","ohueli.net","okleak.com","okmusi.com","okteve.com","onecmd.app","onehack.us","oneotv.com","onepace.co","onepunch.*","onezoo.net","onloop.pro","onmovies.*","onvista.de","openload.*","oploverz.*","origami.me","orirom.com","otomoto.pl","owsafe.com","paminy.com","papafoot.*","parade.com","parents.at","pawchive.*","paypal.com","pbabes.com","pc-guru.it","pcbeta.com","pcgames.de","pctfenix.*","pcworld.es","pdfaid.com","peetube.cc","people.com","petbook.de","phim85.com","pictoa.com","pidlio.com","pilsner.nu","pingit.com","pinkun.com","pirlotv.mx","pitube.net","pixelio.de","pixvid.org","pjstar.com","plaion.com","planeta.pl","planhub.ca","playboy.de","playmh.net","plc247.com","plejada.pl","poapan.xyz","pondit.xyz","poophq.com","popcdn.day","poplinks.*","poranny.pl","porn00.org","porndr.com","pornfd.com","porngo.com","pornhd.com","pornhd8k.*","pornky.com","porntb.com","porntn.com","pornve.com","pornwex.tv","pornx.tube","pornxp.com","pornxp.org","pornxs.com","pouvideo.*","povvideo.*","povvldeo.*","povw1deo.*","povwideo.*","powder.com","powlideo.*","powv1deo.*","powvibeo.*","powvideo.*","powvldeo.*","premid.app","progfu.com","prosongs.*","proxybit.*","proxytpb.*","prydwen.gg","psychic.de","ptztv.live","pudelek.pl","puhutv.com","putlog.net","qthang.net","quicomo.it","radio.zone","raenonx.cc","rakuten.tv","rambler.ru","ranker.com","rawinu.com","rawlazy.si","realgm.com","reddit.com","redfea.com","redgay.net","reeell.com","regio7.cat","rencah.com","reshare.pm","rgeyyddl.*","rgmovies.*","riazor.org","rlxoff.com","rmdown.com","roblox.com","rodude.com","romsget.io","ronorp.net","roshy.tv>>","rrstar.com","rsrlink.in","rule34.art","rule34.xxx","rule34.xyz","rule34ai.*","rumahit.id","s1p1cd.com","s2dfree.to","s3taku.com","sakpot.com","salina.com","samash.com","sanblo.com","savego.org","sbrity.com","sbs.com.au","scribd.com","sctoon.net","scubidu.eu","seeflix.to","serien.cam","seriesly.*","sevenst.us","sexato.com","sexjobs.es","sexkbj.com","sexlist.tv","sexodi.com","sexpin.net","sexpox.com","sexrura.pl","sextor.org","sextvx.com","sfile.mobi","shahid4u.*","shinden.pl","shineads.*","shlink.net","shophq.com","shorttey.*","shortx.net","shortzzy.*","showflix.*","shrink.icu","shrinkme.*","shrt10.com","sibtok.com","sikwap.xyz","silive.com","simpcity.*","skinmc.net","skmedix.pl","smoner.com","snbc13.com","snopes.com","snowmtl.ru","soap2day.*","socebd.com","sohot.cyou","sokobj.com","solewe.com","sourds.net","soy502.com","spaste.com","spiegel.de","spielen.de","sportal.de","sportbar.*","sports24.*","srvy.ninja","ssdtop.com","sshkit.com","ssyou.tube","stardima.*","stemplay.*","stiletv.it","stpm.co.uk","strcloud.*","streamsb.*","streamta.*","strefa.biz","stripe.com","suaurl.com","sunhope.it","supra6.com","surfer.com","szene38.de","tapetus.pl","target.com","taxi69.com","tcpalm.com","tcpvpn.com","tech.wp.pl","tech8s.net","techhx.com","telerium.*","texte.work","th-cam.com","thatav.net","theacc.com","thecut.com","thedaddy.*","theproxy.*","thevidhd.*","thosa.info","thothd.com","thripy.com","tickzoo.tv","tiktok.com","tiscali.it","tmnews.com","tokuvn.com","tokuzl.net","toorco.com","topito.com","toppng.com","torlock2.*","torrent9.*","tranny.one","trust.zone","trzpro.com","tsubasa.im","tsz.com.np","tubesex.me","tubous.com","tubsexer.*","tubtic.com","tugaflix.*","tulink.org","tumblr.com","tunein.com","turbovid.*","tutelehd.*","tutsnode.*","tutwuri.id","tuxnews.it","tv0800.com","tvline.com","tvnz.co.nz","tvtoday.de","twatis.com","twihub.net","uctnew.com","uindex.org","uiporn.com","unito.life","uol.com.br","up-load.io","upbaam.com","updato.com","updown.cam","updown.fun","updown.icu","upicsz.com","uplinkto.*","uploadev.*","uploady.io","uporno.xxx","uprafa.com","ups2up.fun","upskirt.tv","uptobhai.*","uptomega.*","urlpay.net","usagoals.*","userload.*","usnews.com","ustream.to","uupbom.com","vadbam.com","vadbam.net","vadbom.com","vcloud.lol","vcstar.com","vdbtm.shop","vecloud.eu","veganab.co","vevioz.com","vgames.fun","vgmlinks.*","vidapi.xyz","vidaraa.cc","vidbam.org","vidbox.dev","vidcloud.*","vidcorn.to","vidembed.*","videyx.cam","videzz.net","vidlii.com","vidnest.io","vidomo.xyz","vidoza.net","vidply.com","viduro.top","viduyy.com","viewfr.com","vipboxtv.*","vipotv.com","vipstand.*","vivatube.*","vizcloud.*","vod.tvp.pl","vortez.net","vrporn.com","vscode.dev","vstream.id","vvide0.com","vvtlinks.*","wapkiz.com","warcok.xyz","warezcdn.*","warps.club","watch32.sx","watch4hd.*","watcho.com","watchug.to","watchx.top","wawacity.*","weather.us","web1s.asia","webcafe.bg","weshare.is","weszlo.com","wetter.com","wetter3.de","wikwiki.cv","wintub.com","woiden.com","wooflix.tv","worder.cat","woxikon.de","ww9g.com>>","www.cc.com","x-x-x.tube","xanimu.com","xasiat.com","xberuang.*","xhamster.*","xhopen.com","xhspot.com","xhtree.com","xhvid1.com","xiaopan.co","xmorex.com","xmovie.pro","xmovies8.*","xnxx.party","xpicse.com","xprime4u.*","xprivo.com","xrares.com","xsober.com","xspiel.com","xsz-av.com","xszav.club","xvideis.cc","xxgasm.com","xxmovz.com","xxxdan.com","xxxfiles.*","xxxmax.net","xxxrip.net","xxxsex.pro","xxxtik.com","xxxtor.com","xxxxsx.com","y2mate.com","y2tube.pro","ymknow.xyz","yomovies.*","youapk.net","youmath.it","youpit.xyz","youwatch.*","yseries.tv","ystream.id","ytanime.tv","ytboob.com","ytjar.info","ytmp4.live","yts-subs.*","yumacs.com","yuppow.com","yuvutu.com","z12z0vla.*","zeefiles.*","zenkaj.com","zeta-ai.io","zilinak.sk","zillow.com","zoechip.cc","zoechip.gg","zpaste.net","zthots.com","0123movie.*","0gomovies.*","0rechner.de","10alert.com","111watcho.*","11xmovies.*","123animes.*","123movies.*","12thman.com","141tube.com","173.249.8.3","17track.net","18comic.vip","1movieshd.*","2gomovies.*","3bmeteo.com","3d-porn.org","3hentai.net","3xfaktor.hu","423down.com","4funbox.com","4gousya.net","4players.de","4pornhd.com","4shared.com","4spaces.org","4tymode.win","5j386s9.sbs","69games.xxx","7review.com","7starmv.com","80-talet.se","8tracks.com","9animetv.to","9goals.live","9jarock.org","a-hentai.tv","aagmaal.com","abs-cbn.com","abstream.to","ad-doge.com","ad4msan.com","adictox.com","adisann.com","adshrink.it","afilmywap.*","africue.com","afrodity.sk","ahmedmode.*","aiailah.com","aipebel.com","akirabox.to","allkpop.com","almofed.com","almursi.com","altcryp.com","alttyab.net","analdin.com","anavidz.com","and-more.co","andiim3.com","anibatch.me","anichin.top","anihq.org>>","animahd.com","anime-i.com","anime3d.xyz","animeblix.*","animecix.tv","animehay.tv","animehub.ac","animepahe.*","animesex.me","anitube.vip","aniwixi.xyz","aniworld.to","anomize.xyz","anonymz.com","anxcinema.*","anyporn.com","anysex.club","aofsoru.com","aosmark.com","apkdink.com","apkhihe.com","apkshrt.com","aplus.my.id","app.plex.tv","apritos.com","aquipelis.*","arabstd.com","arabxnx.com","arakpop.net","arbweb.info","area51.porn","arenabg.com","arkadmin.fr","artnews.com","asia2tv.com","asianal.xyz","asiangay.tv","asianload.*","asianplay.*","ask4movie.*","asmr18.fans","asmwall.com","aternos.org","ausfile.com","auszeit.bio","autobild.de","autokult.pl","automoto.it","autopixx.de","autoroad.cz","autosport.*","avanti24.pl","avcesar.com","avitter.net","axomtube.in","ayatoon.com","azmath.info","azmovies.to","b2bhint.com","babaktv.com","babeswp.com","babyclub.de","badjojo.com","badtaste.it","barfuck.com","batcave.biz","batman.city","bbwfest.com","bcmanga.com","bdcraft.net","bdmusic23.*","bdmusic28.*","bdsmporn.cc","beelink.pro","beinmatch.*","bengals.com","berich8.com","berklee.edu","bfclive.com","bg-gledai.*","bi-girl.net","bigconv.com","bigojav.com","bigshare.io","bigwank.com","bikemag.com","bitlinks.pw","bitzite.com","blavity.com","blogue.tech","blu-ray.com","blurayufr.*","bokepxv.com","bolighub.dk","bollyflix.*","book18.fans","bootdey.com","bowfile.com","braflix.win","brbeast.com","brbushare.*","brigitte.de","bristan.com","browser.lol","bsierad.com","btcbitco.in","btvsport.bg","btvsports.*","buondua.com","buzzfeed.at","buzzfeed.de","bx-zone.com","bypass.city","bypass.link","cafenau.com","camclips.tv","camsclips.*","camslib.com","camwhores.*","canaltdt.es","carbuzz.com","ch-play.com","chatgbt.one","chatgpt.com","chefkoch.de","chicoer.com","chochox.com","cima-club.*","cinecloud.*","cinefreak.*","civicxi.com","civitai.com","civitai.red","claimrbx.gg","clapway.com","cloubix.com","cloudfam.io","club386.com","cocorip.net","coinclix.co","coldfrm.org","collater.al","colnect.com","commands.gg","comnuan.com","comohoy.com","converto.io","coomer1.net","corneey.com","corriere.it","cpmlink.net","cpmlink.pro","crackle.com","crazydl.net","crdroid.net","criczop.com","csurams.com","cubuffs.com","cuevana.pro","cults3d.com","cupra.forum","cut-fly.com","cutearn.net","cutyion.com","daddyhd.*>>","daddylive.*","daftsex.biz","daftsex.net","daftsex.org","daij1n.info","daily.co.jp","dailyweb.pl","damitv.live","daozoid.com","datadoghq.*","ddlvalley.*","decider.com","decrypt.day","deltabit.co","devotag.com","dexerto.com","digit77.com","digitask.ru","direct-dl.*","discord.com","disheye.com","diudemy.com","divxtotal.*","dj-figo.com","djqunjab.in","dlpanda.com","dlstreams.*","dma-upd.org","dogdrip.net","donlego.com","dotycat.com","doumura.com","douploads.*","downsub.com","dozarte.com","dramacool.*","dramamate.*","dramanice.*","drawize.com","droplink.co","drraypc.com","ds2play.com","dsharer.com","dstat.space","duboku.info","dudefilms.*","dz4link.com","dziennik.pl","e-glossa.it","earnbee.xyz","earnhub.net","easy-coin.*","easybib.com","ebookdz.com","echiman.com","echodnia.eu","ecomento.de","edjerba.com","edp24.co.uk","edziecko.pl","einthusan.*","embasic.pro","embedhd.org","embedmoon.*","embedtv.net","empflix.com","emudesk.com","emuenzen.de","enagato.com","eoreuni.com","eponuda.com","eporner.com","eroasmr.com","erogames.to","erothots.co","erowall.com","esgeeks.com","eshentai.tv","eskarock.pl","eslfast.com","europixhd.*","everand.com","everia.club","everyeye.it","exalink.fun","exeporn.net","f4splay.vip","f51rm.com>>","facet.wp.pl","fapdrop.com","fapguru.com","faptube.com","fareeqx.com","farescd.com","fastdokan.*","fastream.to","fastssh.com","fbstream.is","fbstreams.*","fchopin.net","feedzop.com","fembedx.top","feyorra.top","fffmovies.*","figtube.com","file-me.top","file-up.org","file4go.com","file4go.net","filecloud.*","filecrypt.*","filelions.*","filemooon.*","filepress.*","fileq.games","fileroy.com","filesamba.*","filmcdn.top","filmez.club","filmisub.cc","films5k.com","filmy-hit.*","filmy4web.*","filmydown.*","filmygod6.*","firefile.cc","fit4art.com","flixrave.me","flixsix.com","fluentu.com","fluvore.com","fmovies0.cc","fmoviesto.*","folkmord.se","foodxor.com","footybite.*","forumdz.com","fosters.com","foumovies.*","foxtube.com","freecode.sh","freenem.com","freepik.com","frpgods.com","fseries.org","ftuapps.dev","fuckfuq.com","funcrot.net","funradio.fr","futemax.zip","g-porno.com","gal-dem.com","gamcore.com","game-2u.com","game3rb.com","gameblog.in","gameblog.jp","gamedrive.*","gamehub.cam","gamelab.com","gamer18.net","gamestar.de","gameswelt.*","gametop.com","gamewith.jp","gamezone.de","gamezop.com","garaveli.de","gaytail.com","gazzetta.gr","gazzetta.it","gcloud.live","gedichte.ws","genialne.pl","genpick.app","get-to.link","getmega.net","getthit.com","getwink.dev","gevestor.de","gezondnu.nl","ggbases.com","girlmms.com","girlshd.xxx","gisarea.com","gitizle.vip","gizmodo.com","glianec.com","globetv.app","go.fakta.id","go.zovo.ink","gobison.com","gocards.com","godeacs.com","godmods.com","godtube.com","goducks.com","gofilms4u.*","gofrogs.com","gogifox.com","gogoanime.*","goheels.com","gojacks.com","gokerja.net","golobos.com","gomovies.pk","gomoviesc.*","gooplay.net","gorating.in","gosexy.mobi","gostyn24.pl","goto.com.np","gotporn.com","govexec.com","grafikos.cz","gsmware.com","guhoyas.com","gulf-up.com","gumtree.com","gupload.xyz","h-flash.com","haaretz.com","hagalil.com","hagerty.com","hardgif.com","hartziv.org","haxmaps.com","haxnode.net","hblinks.pro","hdbraze.com","hdeuropix.*","hdmotori.it","hdmozi.hu>>","hdonline.co","hdpicsx.com","hdpornt.com","hdtodayz.to","hdtube.porn","helmiau.com","hentai20.io","hentaila.tv","herexxx.com","herzporno.*","hes-goals.*","hexload.com","hhdmovies.*","himovies.sx","hindi.trade","hiphopa.net","history.com","hmanga.asia","holavid.com","hoofoot.net","hornpot.net","hornyfap.tv","hornyhill.*","hotabis.com","hotbabes.tv","hotcars.com","hotfm.audio","hotgirl.biz","hotleak.vip","hotleaks.tv","hotscope.tv","hotscopes.*","hotshag.com","hotstar.com","htrnews.com","htsport.org","huaren.live","hubdrive.de","hubison.com","hubstream.*","hubzter.com","hurawatch.*","huskers.com","huurshe.com","hwreload.it","hygiena.com","hypesol.com","icgaels.com","idlixku.com","iegybest.co","iframejav.*","iggtech.com","iimanga.com","iklandb.com","imageweb.ws","imgcloud.pw","imgjjtr.sbs","imgoutlet.*","imgtaxi.com","in91vip.win","infocorp.io","infokik.com","inkapelis.*","instyle.com","inverse.com","ipa-apps.me","iporntv.net","iptvbin.com","irunfar.com","isosite.org","ispunlock.*","itavisen.no","itpro.co.uk","itudong.com","jaguars.com","jaiefra.com","japanfuck.*","japanporn.*","japansex.me","japscan.lol","javbake.com","javball.com","javbobo.com","javboys.com","javcock.com","javdock.com","javdoge.com","javfull.net","javgrab.com","javhd.today","javhoho.com","javideo.net","javlion.xyz","javmenu.com","javmeta.com","javpool.com","javsex.guru","javx357.com","javynow.com","jcutrer.com","jeep-cj.com","jelonka.com","jetanimes.*","jetpunk.com","jezebel.com","jkanime.net","jnovels.com","jobnoid.net","jocooks.com","jotapov.com","jpg.fishing","jxoplay.xyz","kaembed.net","karanpc.com","kashtanka.*","kb.arlo.com","kell.org.in","khohieu.com","kiaporn.com","kickassgo.*","kimoitv.com","kinoking.cc","kissanime.*","kissasia.cc","kissasian.*","kisscos.net","kissmanga.*","kjanime.net","klettern.de","kmansin09.*","kochamjp.pl","kodaika.com","kolyoom.com","komikcast.*","kompoz2.com","kpkuang.org","kppk983.com","ksuowls.com","kumaraw.com","l23movies.*","l2crypt.com","laposte.net","lapresse.ca","lastampa.it","latimes.com","latitude.to","latlong.net","lbprate.com","leaknud.com","lewdweb.net","lewebde.com","lfpress.com","lgcnews.com","lgwebos.com","libertyvf.*","lichess.org","lifeline.de","liflix.site","likemag.com","linclik.com","linegee.net","link-to.net","linkmake.in","linkrex.net","links-url.*","linksfire.*","linkshere.*","linksmore.*","lite-link.*","lokalo24.de","lookimg.com","lookmovie.*","losmovies.*","losporn.org","lostineu.eu","lovefap.com","lscomic.com","luluvid.com","luxmovies.*","m.akkxs.net","m.iqiyi.com","m1xdrop.com","m1xdrop.net","m4maths.com","madoohd.com","madouqu.com","magesy.blog","magesypro.*","mamastar.jp","mandiner.hu","manga1000.*","manga1001.*","mangahub.io","mangasail.*","mangatv.net","manhwa18.cc","maths.media","mature4.net","mavanimes.*","mavavid.com","maxstream.*","mcdlpit.com","mchacks.net","mcloud.guru","mcxlive.org","medisite.fr","mega1080p.*","megafile.io","megavideo.*","mein-mmo.de","melodelaa.*","mephimtv.cc","mercari.com","messitv.net","metavise.in","mgoblue.com","mhdsports.*","mhscans.com","miiixdrop.*","mirrorace.*","mirrored.to","mlbstream.*","mmfenix.com","mmsmaza.com","mobifuq.com","moenime.com","momon-ga.la","momondo.com","momvids.com","moonembed.*","moonmov.pro","motohigh.pl","motphimr.io","moviebaaz.*","movied.link","movieku.ink","movieon21.*","movieplay.*","movieruls.*","movierulz.*","movies123.*","movies4me.*","movies4u3.*","moviesda4.*","moviesden.*","movieshub.*","moviesjoy.*","moviesmod.*","moviesmon.*","moviesx.org","moviewr.com","moviezwap.*","movizland.*","mozilla.org","mp3-now.com","mp3juices.*","mp3yeni.org","mp4moviez.*","mpo-mag.com","mr9soft.com","mrexcel.com","mrunblock.*","mtb-news.de","mtlblog.com","muchfap.com","multiup.org","muthead.com","muztext.com","mycloudz.cc","myflixerz.*","mygalls.com","mymp3song.*","mytoolz.net","myunity.dev","myvalley.it","myvidmate.*","myxclip.com","narcity.com","nbabox.co>>","nbastream.*","nbch.com.ar","nbcnews.com","needbux.com","needrom.com","nekopoi.*>>","nelomanga.*","nemenlake.*","neopets.com","netfapx.com","netflix.com","netfuck.net","netplayz.ru","netxwatch.*","netzwelt.de","newscon.org","newsmax.com","nextgov.com","nflbite.com","nflstream.*","nhentai.net","nhlstream.*","nicekkk.com","nichapk.com","nimegami.id","nkreport.jp","notandor.cn","novelism.jp","novohot.com","novojoy.com","nowiny24.pl","nowmovies.*","nrj-play.fr","nsfwr34.com","ntriver.org","nudevista.*","nulakers.ca","nunflix.org","nyahentai.*","nysainfo.pl","ofilmywap.*","ogomovies.*","ohentai.org","ohmymag.com","okstate.com","olarila.com","omuzaani.me","onhockey.tv","onifile.com","onlyfans.to","onneddy.com","ontools.net","onworks.net","optimum.net","ortograf.pl","osxinfo.net","otakudesu.*","otakuindo.*","oubghas.xyz","outletpic.*","overgal.com","overtake.gg","ovester.com","p2pplay.pro","packers.com","pagesix.com","paketmu.com","papahd.club","papalah.com","paradisi.de","parents.com","parispi.net","pasokau.com","pawchive.pw","payskip.org","pcbolsa.com","pcgamer.com","pdfdrive.to","pdfsite.net","pelisplus.*","peppe8o.com","perelki.net","pesktop.com","pewgame.com","pezporn.com","phim1080.in","pianmanga.*","picngt.shop","pilot.wp.pl","pinkporno.*","piratebay.*","pitiurl.com","pixsera.net","pksmovies.*","pkspeed.net","play.tv3.ee","play.tv3.lt","play.tv3.lv","playmate.to","playrust.io","playtamil.*","playtube.tv","plus.rtl.de","pngitem.com","pngreal.com","pogolinks.*","polygon.com","pomorska.pl","pooembed.eu","porcore.com","porn3dx.com","porn77.info","porn78.info","porndaa.com","porndex.com","porndig.com","porndoe.com","porndude.tv","porngem.com","porngun.net","pornhex.com","pornhub.com","pornkai.com","pornken.com","pornkino.cc","pornktube.*","pornmam.com","pornmom.net","porno-365.*","pornoman.pl","pornomoll.*","pornone.com","pornovka.cz","pornoxo.com","pornpaw.com","pornsai.com","porntin.com","porntry.com","pornult.com","poscitech.*","povvvideo.*","powstream.*","powstreen.*","ppatour.com","primesrc.me","primewire.*","prisjakt.no","promobil.de","pronpic.org","pulpo69.com","pupuweb.com","purplex.app","putlocker.*","pvip.gratis","pxtech.site","qartulad.in","quizack.com","quizlet.com","quizzop.com","radamel.icu","radiozet.pl","raiders.com","rainanime.*","rakuten.com","raw1001.net","rawkuma.com","rawkuma.net","rawkuro.net","readfast.in","readmore.de","realbbc.xyz","recorder.ca","redding.com","redgifs.com","redlion.net","redporno.cz","redtub.live","redwap2.com","redwap3.com","reifporn.de","rekogap.xyz","repelis.net","repelisgt.*","repelishd.*","repelisxd.*","repicsx.com","resetoff.pl","rethmic.com","retrac.info","retrotv.org","reuters.com","reverso.net","riedberg.tv","rimondo.com","rl6mans.com","rlshort.com","roadbike.de","rocklink.in","rogoyume.jp","romfast.com","romsite.org","rpmplay.xyz","rpupdate.cc","rubystm.com","rubyvid.com","rugby365.fr","rule34h.com","runmods.com","runpane.com","rvguide.com","ryxy.online","s0ft4pc.com","saekita.com","safelist.eu","sailnet.com","sandrives.*","sankaku.app","sansat.link","sararun.net","sat1gold.de","satcesc.com","savelinks.*","savemedia.*","savetub.com","sbbrisk.com","sbchill.com","scenedl.org","scenexe2.io","schadeck.eu","sciagnij.pl","scripai.com","sctimes.com","sdefx.cloud","seclore.com","secuhex.com","see-xxx.com","semawur.com","sembunyi.in","sendvid.com","seoworld.in","serengo.net","serially.it","seriemega.*","seriesflv.*","seselah.com","sexavgo.com","sexdiaryz.*","sexemix.com","sexetag.com","sexmoza.com","sexpuss.org","sexsaoy.com","sexuhot.com","sexygirl.cc","shaheed4u.*","sharclub.in","sharedisk.*","sharing.wtf","shavetape.*","shikotch.in","shortearn.*","shrlink.top","sigtalk.com","simsdom.com","siteapk.net","sitepdf.com","sixsave.com","skybap.shop","smarturl.it","smplace.com","snaptik.app","socks24.org","soft112.com","softrop.com","solobari.it","soninow.com","sosuroda.pl","soundpark.*","souqsky.net","southpark.*","spambox.xyz","spankbang.*","speakev.com","speedporn.*","spinbot.com","sporcle.com","sport365.fr","sportbet.gr","sportcast.*","sportlive.*","sportshub.*","spotify.com","spycock.com","srcimdb.com","sreality.cz","ssoap2day.*","ssrmovies.*","staaker.com","stagatv.com","starmusiq.*","steamgg.net","steamplay.*","steanplay.*","sterham.net","stickers.gg","stmruby.com","strcloud.in","streamcdn.*","streamed.su","streamers.*","streamhoe.*","streamhub.*","streamix.so","streamm4u.*","streamup.ws","strikeout.*","strp2p.site","subdivx.com","subedlc.com","submilf.com","subsvip.com","suikora.com","sukuyou.com","sulasok.mom","sundberg.ws","sushiscan.*","svrider.com","swatalk.com","swtimes.com","t-online.de","tabootube.*","tagblatt.ch","takimag.com","tamilyogi.*","tandess.com","taodung.com","tattle.life","tcheats.com","tdtnews.com","teachoo.com","techbook.de","techforu.in","technews.tw","telenord.it","teltarif.de","tempr.email","terabox.fun","teralink.me","testedich.*","thapcam.net","thaript.com","the-sun.com","thelanb.com","therams.com","theroot.com","thespun.com","thestar.com","theweek.com","thewhig.com","thisvid.com","thotcity.su","thotporn.tv","thotsbay.tv","threads.com","threads.net","tikmate.app","timeful.app","titantv.com","titulky.com","tmailor.com","tnaflix.com","todaypktv.*","tonspion.de","toolxox.com","toonanime.*","toonily.com","topgear.com","topmovies.*","topshare.in","topsport.bg","totally.top","trahino.net","tranny6.com","trgtkls.org","tribuna.com","trickms.com","tromcap.com","trxking.xyz","tryvaga.com","ttsfree.com","tubator.com","tube18.sexy","tuberel.com","tubsxxx.com","tukoz.com>>","tunebat.com","turkmmo.com","tutflix.org","tutvlive.ru","tv-media.at","tv.bdix.app","tvseries.in","tw-calc.net","twitchy.com","twitter.com","ubbulls.com","ucanwatch.*","ufcstream.*","uhdmovies.*","uiiumovie.*","uknip.co.uk","umterps.com","unblockit.*","uozzart.com","updown.link","uploadbaz.*","uploadhub.*","uploadrar.*","upns.online","uproxy2.biz","uprwssp.org","upstore.net","upstream.to","uptime4.com","uptobox.com","usfdons.com","usgamer.net","ustvgo.live","uticaod.com","uyeshare.cc","v2movies.me","v6embed.xyz","vague.style","variety.com","vaughn.live","vectorx.top","vegamovie.*","ver-pelis.*","verizon.com","veronica.uk","vexfile.com","vexmovies.*","vf-film.net","vgamerz.com","vidavra.com","vidcloud9.*","videezy.com","vidello.net","videovard.*","videoxxx.cc","videplay.us","videq.cloud","vidfast.pro","vidlink.pro","vidload.net","vidnest.fun","vidshar.org","vidshare.tv","vidspeed.cc","vidsrcme.ru","vidstream.*","vidtube.one","vikatan.com","vikings.com","vikuy.click","vip-box.app","vipleague.*","vipracing.*","vipshort.in","vipstand.se","viptube.com","virabux.com","visalist.io","visible.com","viva100.com","vixcloud.cc","vixcloud.co","vizcloud2.*","vkprime.com","voirfilms.*","voyeurhit.*","vrcmods.com","vsembed.com","vstdrive.in","vulture.com","vvtplayer.*","vw-page.com","w.grapps.me","waploaded.*","watchfree.*","watchporn.*","wayfair.com","wcostream.*","weadown.com","weather.com","webcras.com","webfail.com","webflix.bio","webrick.com","webtoon.xyz","weerslag.nl","weights.com","wetsins.com","weviral.org","wgzimmer.ch","why-tech.it","wideo.wp.pl","wildwap.com","winshell.de","wintotal.de","woffxxx.com","wonporn.com","wowroms.com","wupfile.com","wvt.free.nf","www.msn.com","wyborcza.pl","x-x-x.video","xbokeps.com","xcandid.vip","xemales.com","xflixbd.com","xforum.live","xfreehd.com","xgroovy.com","xhamster.fm","xhamster1.*","xhamster2.*","xhamster3.*","xhamster4.*","xhamster5.*","xhamster7.*","xhamster8.*","xhmoon5.com","xhreal2.com","xhreal3.com","xhtotal.com","xhwide5.com","xmateur.com","xmovies08.*","xnxxcom.xyz","xozilla.xxx","xpicu.store","xpornzo.com","xpshort.com","xsanime.com","xubster.com","xvideos.com","xx.knit.bid","xxxmovies.*","xxxshut.com","xztgl.com>>","y-2mate.com","y2meta.mobi","yamsoti.com","yesmovies.*","yesporn.vip","yestech.xyz","yifysub.net","ymovies.vip","yomovies1.*","youjizz.com","youshort.me","youtube.com","yt2conv.com","ytmp3cc.net","ytsubme.com","yumeost.net","yupflix.com","yupflix.org","yurn.online","zedporn.com","zeilink.net","zerioncc.pl","zerogpt.com","ziperto.com","zlpaste.net","zoechip.com","zyromod.com","0123movies.*","0cbcq8mu.com","0l23movies.*","0ochi8hp.com","10-train.com","1024tera.com","103.74.5.104","123-movies.*","1234movies.*","123animes.ru","123moviesc.*","123moviess.*","123unblock.*","1340kbbr.com","16honeys.com","185.53.88.15","18tubehd.com","1fichier.com","1madrasdub.*","1primewire.*","2017tube.com","2cf0xzdu.com","2fb9tsgn.fun","2madrasdub.*","398fitus.com","3gaytube.com","45.86.86.235","456movie.com","4archive.org","4bct9.live>>","4edtcixl.xyz","4fansites.de","4k2h4w04.xyz","4live.online","4movierulz.*","5moviess.com","720pstream.*","7hitmovies.*","8teenxxx.com","a6iqb4m8.xyz","ablefast.com","aboedman.com","absoluporn.*","abysscdn.com","acapellas.eu","adbypass.org","adcrypto.net","addonbiz.com","addtoany.com","adjaranet.ai","adsurfle.com","adultfun.net","advnture.com","aegeanews.gr","afl3ua5u.xyz","afreesms.com","afrotech.com","airflix1.com","airliners.de","akinator.com","akirabox.com","alcasthq.com","alexsports.*","aliancapes.*","allcalidad.*","alliptvs.com","allmusic.com","allosurf.net","alotporn.com","alphatron.tv","alrincon.com","alternet.org","amarillo.com","amateur8.com","amestrib.com","amnaymag.com","amtil.com.au","androidaba.*","anhdep24.com","animalia.bio","anime-jl.net","anime3rb.com","animefire.io","animeflv.net","animefreak.*","animelok.xyz","animesanka.*","animeunity.*","animexin.vip","animixplay.*","aninami.site","aninavi.blog","anisubindo.*","anmup.com.np","annabelle.ch","anonmp4.help","ansembed.net","antiadtape.*","antonimos.de","anybunny.com","apetube.asia","apkcombo.com","apkdrill.com","apkmodhub.in","apkprime.org","apkship.shop","apnablogs.in","app.vaia.com","apps2app.com","appsbull.com","appsmodz.com","aptisweb.com","aranzulla.it","arcaxbydz.id","arkadium.com","arolinks.com","aroratr.club","artforum.com","asiaflix.net","asianporn.li","askim-bg.com","astrozop.com","atglinks.com","atgstudy.com","atozmath.com","audiotools.*","audizine.com","autoblog.com","autodime.com","autoembed.cc","autonews.com","autorevue.at","az-online.de","azoranov.com","azores.co.il","b-hentai.com","babesexy.com","babiato.tech","babygaga.com","bagpipe.news","baithak.news","bandstand.ph","banned.video","baramjak.com","barchart.com","baritoday.it","batchkun.com","batporno.com","bbyhaber.com","bceagles.com","beemtube.com","beingtek.com","benchmark.pl","bestlist.top","bestwish.lol","bike-news.jp","biletomat.pl","bilibili.com","biopills.net","biovetro.net","birdurls.com","bitchute.com","bitssurf.com","bittools.net","blog-dnz.com","blogmado.com","blogmura.com","bloground.ro","blwideas.com","bobolike.com","bollydrive.*","bollyshare.*","boltbeat.com","bookfrom.net","bookriot.com","boredbat.com","boundhub.com","boysfood.com","br0wsers.com","braflix.tube","brainzaps.tv","brawlify.com","bright-b.com","brobokep.org","bronco6g.com","bsmaurya.com","bubraves.com","buffsports.*","buffstream.*","bugswave.com","bullfrag.com","burakgoc.com","burbuja.info","burnbutt.com","buyjiocoin.*","bysebuho.com","bysekoze.com","bysewihe.com","byswiizen.fr","bz-berlin.de","calbears.com","callfuck.com","camaro7g.com","camhub.world","camlovers.tv","camporn.tube","camwhores.tv","camwhorez.tv","capoplay.net","cardiagn.com","carnewz.site","cashbux.work","casperhd.com","casthill.net","cataz.stream","catcrave.com","catholic.com","cctvwiki.com","cdn.vifey.de","celebmix.com","celibook.com","cesoirtv.com","channel4.com","chargers.com","chatango.com","checktls.com","chillizet.pl","chopchat.com","choralia.net","chzzkban.xyz","cinedetodo.*","cinemabg.net","cinemaxxl.de","cjonline.com","claimbits.io","claimtrx.com","clickapi.net","clicporn.com","clix4btc.com","clockskin.us","closermag.fr","cocogals.com","codeberg.org","coderblog.in","codesnse.com","coindice.win","coinsrev.com","collider.com","compsmag.com","compu-pc.com","cool-etv.net","cosmicapp.co","couchtuner.*","coursera.org","cracking.org","crazyblog.in","cricwatch.io","cryptowin.io","cuevana8.com","cuts-url.com","cwc.utah.gov","cyberdrop.me","cyberleaks.*","cyclones.com","cyprus.co.il","czechsex.net","da-imnetz.de","daddylive1.*","dafideff.com","dafontvn.com","daftporn.com","dailydot.com","dailysport.*","daotekno.com","darkibox.com","datacheap.io","datanodes.to","datawav.club","dawntube.com","ddlvalley.me","deadline.com","deadspin.com","decanter.com","deckshop.pro","decorisi.com","deepbrid.com","deephot.link","derwesten.de","descarga.xyz","desi.upn.bio","desihoes.com","desiupload.*","desivideos.*","deviants.com","digimanie.cz","dikgames.com","dir-tech.com","dirproxy.com","dirtyfox.net","dirtyporn.cc","dispatch.com","distanta.net","divicast.com","divxtotal1.*","djpunjab2.in","dl-protect.*","dlupload.com","dndsearch.in","dokumen.tips","domahatv.com","doodstream.*","dotabuff.com","doujindesu.*","downloadr.in","drakecomic.*","dreamdth.com","dredyson.com","drivefire.co","drivemoe.com","drivers.plus","dropbang.net","dropgalaxy.*","drsnysvet.cz","drublood.com","ds2video.com","dukeofed.org","duolingo.com","dutchycorp.*","dvd-flix.com","eastream.net","ecamrips.com","eclypsia.com","edukaroo.com","egram.com.ng","egyanime.com","ehotpics.com","elcultura.pl","electsex.com","elvocero.com","embed4me.com","embedtv.best","emporda.info","endbasic.dev","eng-news.com","engvideo.net","enlacito.com","epson.com.cn","eroclips.org","erofound.com","erogarga.com","eropaste.net","eroticmv.com","esportivos.*","estrenosgo.*","estudyme.com","et-invest.de","etonline.com","eurogamer.de","eurogamer.es","eurogamer.it","eurogamer.pt","euronews.com","eurostream.*","evernia.site","evfancy.link","ex-foary.com","examword.com","exceljet.net","expertvn.com","eymockup.com","ezeviral.com","facebook.com","factable.com","fairyhorn.cc","faiviral.com","fansided.com","fansmega.com","fapality.com","fapfappy.com","fastilinks.*","fat-bike.com","fc2stream.tv","fedscoop.com","feed2all.org","fehmarn24.de","femdomtb.com","ferdroid.net","fetchfile.me","fileguard.cc","fileguru.net","filemoon.*>>","filerice.com","filescdn.com","filessrc.com","filezipa.com","filmifen.com","filmisongs.*","filmizip.com","filmizletv.*","filmy4wap1.*","filmygod13.*","filmyone.com","filmyzilla.*","financid.com","finevids.xxx","firestream.*","firstonetv.*","fitforfun.de","fivemdev.org","flaticon.com","flexy.stream","flexyhit.com","flightsim.to","flixbaba.com","flowsnet.com","flstv.online","flvto.com.co","fm-arena.com","fmoonembed.*","footybite.to","forexrw7.com","forogore.com","forplayx.ink","fotopixel.es","freemovies.*","freemp3.tube","freeshib.biz","freetron.top","freewsad.com","fremdwort.de","freshbbw.com","fsileaks.com","fuckmilf.net","fullboys.com","fullcinema.*","fullhd4k.com","fuskator.com","futemais.net","fxpornhd.com","galaxyos.net","game-owl.com","gamebrew.org","gamefast.org","gamekult.com","gamer.com.tw","gamerant.com","gamerxyt.com","games.get.tv","games.wkb.jp","gameslay.net","gameszap.com","gametter.com","gamezizo.com","gamingsym.in","gatagata.net","gay4porn.com","gaystream.pw","gayteam.club","gazeta.press","gculopes.com","gekkonen.net","gelbooru.com","gentside.com","geo-film.org","geofilms.net","gerbeaud.com","getitfree.cn","getmodsapk.*","gifcandy.net","gioialive.it","globes.co.il","globfone.com","gniewkowo.eu","gnusocial.jp","go2share.net","goanimes.vip","gobadgers.ca","gocast123.me","gogoanimes.*","gogriffs.com","golancers.ca","gomuraw.blog","gonzoporn.cc","goracers.com","gosexpod.com","gottanut.com","goxavier.com","gplastra.com","grazymag.com","greekfun.net","grigtube.com","grosnews.com","gseagles.com","gsmarena.com","gsmhamza.com","guidetnt.com","gurusiana.id","h-game18.xyz","habuteru.com","hachiraw.net","hackstore.me","halloporno.*","hanime24.com","harbigol.com","hbnews24.com","hbrfrance.fr","hcaptcha.com","hdfcfund.com","hdhub4u.fail","hdmoviehub.*","hdmovies23.*","hdmovies4u.*","hdmovies50.*","hdpopcorns.*","hdporn92.com","hdpornos.net","hdvideo9.com","hellmoms.com","helpdice.com","hentai2w.com","hentai4k.com","hentaicube.*","hentaigo.com","hentaila.com","hentaimoe.me","hentais.tube","hentaitk.net","hentaizm.fun","heqviral.com","hi0ti780.fun","highporn.net","hiperdex.com","hipsonyc.com","hispajav.com","hivetoon.com","hktvmall.com","hmanga.world","hometalk.com","hostmath.com","hqporner.com","hubdrive.com","huffpost.com","hurawatch.cc","hwzone.co.il","hyderone.com","hydrogen.lat","hypnohub.net","ibradome.com","icutlink.com","icyporno.com","idealight.it","idesign.wiki","iguarras.com","ihdstreams.*","ilovephd.com","ilpescara.it","imagefap.com","imdpu9eq.com","imgadult.com","imgblaze.net","imgclick.net","imgflare.com","imgfrost.net","imgprime.com","imgspark.com","imgtag.co.kr","imgtorrnt.in","imintweb.com","indian-tv.cz","indianxxx.us","indystar.com","infofuge.com","informer.com","instamod.app","interssh.com","intro-hd.net","ipacrack.com","ipatriot.com","iptvapps.net","iptvspor.com","iputitas.net","iqksisgw.xyz","itainews.com","iwanttfc.com","izzylaif.com","jaktsidan.se","jalopnik.com","japanporn.tv","japteenx.com","jav-asia.top","javboys.tv>>","javbraze.com","javguard.xyz","javhahaha.us","javhdz.today","javindo.site","javjavhd.com","javmelon.com","javplaya.com","javplayer.cc","javplayer.me","javprime.net","javquick.com","javrave.club","javtiful.com","javturbo.xyz","jconline.com","jenpornuj.cz","jeshoots.com","jmzkzesy.xyz","jobfound.org","jobsheel.com","jockantv.com","joymaxtr.net","joziporn.com","jsfiddle.net","jsonline.com","juba-get.com","jujmanga.com","kabeleins.de","kafeteria.pl","kakitengah.*","kamehaus.net","kaoskrew.org","karanapk.com","katmoviehd.*","kattracker.*","kaystls.site","keygate.tech","khaddavi.net","khatrimaza.*","khsn1230.com","kickasskat.*","kinisuru.com","kinkyporn.cc","kino-zeit.de","kiss-anime.*","kisstvshow.*","klubsports.*","knoxnews.com","kollhong.com","konten.co.id","koramaup.com","kpopjams.com","kr18plus.com","kreisbote.de","kstreaming.*","kumapoi.info","kungfutv.net","kunmanga.com","kurazone.net","kusonime.com","ladepeche.fr","landwirt.com","lanjutkeun.*","leaktube.net","lectormh.com","lecturel.com","leechall.com","leprogres.fr","lesbenhd.com","lesbian8.com","lewdzone.com","liddread.com","lifestyle.bg","lifewire.com","likemanga.io","likuoo.video","lineup11.net","linfoweb.com","linkedin.com","linkjust.com","linksaya.com","linkshorts.*","livegore.com","livemint.com","livesport.ws","ln-online.de","lokerwfh.net","longporn.xyz","lookmovie.pn","lookmovie2.*","looopings.nl","lootdest.com","lover937.net","lrepacks.net","lucidcam.com","lulustream.*","luluvdoo.com","luluvido.com","luluvids.top","luscious.net","lusthero.com","luxuretv.com","m-hentai.net","mac2sell.net","macsite.info","mamahawa.com","manga18.club","mangadna.com","mangafire.to","mangagun.net","mangakita.id","mangakoma.ac","mangalek.com","mangamanga.*","manganato.gg","manganelo.tv","mangarawjp.*","mangasco.com","mangoporn.co","mangovideo.*","manhuaga.com","manhuascan.*","manhwa68.com","manhwaus.net","manpeace.org","manyakan.com","manytoon.com","maqal360.com","marmiton.org","masahub2.com","masengwa.com","mashtips.com","masslive.com","mat6tube.com","mathaeser.de","maturell.com","mavanimes.co","maxgaming.fi","mazakony.com","mc-hacks.net","mcfucker.com","mcrypto.club","mdbekjwqa.pw","mdtaiwan.com","mealcold.com","medscape.com","medytour.com","meetimgz.com","mega-mkv.com","mega-p2p.net","megafire.net","megatube.xxx","megaupto.com","meilblog.com","meloradio.pl","metabomb.net","meteolive.it","micmicidol.*","microify.com","midis.com.ar","miixdrop.net","milftoon.xxx","mirror.co.uk","missavtv.com","missyusa.com","mitsmits.com","mixloads.com","mkvcinemas.*","mlbstream.tv","mmsbee27.com","mmsbee47.com","mobitool.net","modcombo.com","moddroid.com","modhoster.de","modsbase.com","modsfire.com","mom4real.com","momo-net.com","momspost.com","momxxx.video","monaco.co.il","moretvtime.*","moshahda.net","motofakty.pl","movie4u.live","moviedokan.*","movieffm.net","moviefreak.*","movielair.cc","movierulzs.*","movierulzz.*","movies123.pk","movies4us.co","moviesapi.to","moviesbaba.*","moviesflix.*","moviesland.*","moviespapa.*","moviesrulz.*","moviesshub.*","moviesxxx.cc","movieweb.com","movstube.net","mp3fiber.com","mp3juices.su","mp4-porn.net","mpg.football","mrscript.net","multporn.net","musictip.net","mutigers.com","myesports.gg","myflixerz.to","myfxbook.com","mylinkat.com","naniplay.com","nanolinks.in","napiszar.com","nar.k-ba.net","natgeotv.com","nbastream.tv","nemumemo.com","nephobox.com","netmovies.to","netoff.co.jp","netuplayer.*","newatlas.com","news.now.com","newsammo.com","newsextv.com","newslive.com","newsmondo.it","nextdoor.com","nextorrent.*","neymartv.net","nflscoop.xyz","nicetube.one","nicknight.de","nicovideo.jp","nifteam.info","niganpro.com","nilesoft.org","niu-pack.com","niyaniya.moe","njherald.com","nkunorse.com","nonktube.com","nosubapp.com","novelasesp.*","novelbob.com","novoglam.com","novoporn.com","nowmaxtv.com","nowtv.com.tr","nptsr.live>>","nsfwgify.com","nsfwzone.xyz","nudecams.xxx","nudedxxx.com","nudistic.com","nudogram.com","nudostar.com","nueagles.com","nugglove.com","nusports.com","nwzonline.de","nyaa.iss.ink","nzbstars.com","oaaxpgp3.xyz","of-model.com","oilprice.com","oimsmosy.fun","oklivetv.com","okulsoru.com","oldcamera.pl","olutposti.fi","olympics.com","oncehelp.com","ondebola.com","oneupload.to","onlinexxx.cc","onlytech.com","onscreens.me","onyxfeed.com","op-online.de","openload.mov","opinie.wp.pl","opomanga.com","optifine.net","orangeink.pk","oricon.co.jp","osuskins.net","otakukan.com","otakuraw.net","ottverse.com","ottxmaza.com","ovagames.com","ovnihoje.com","oyungibi.com","pagalworld.*","pak-mcqs.net","paktech2.com","pal-item.com","pandadoc.com","pandamovie.*","panthers.com","papunika.com","parenting.pl","parzibyte.me","paste.bin.sx","pastepvp.org","pastetot.com","patriots.com","pay4fans.com","pc-hobby.com","pcgamesn.com","pdfindir.net","peachify.top","peekvids.com","pelimeli.com","pelis182.net","pelisflix2.*","pelishouse.*","pelispedia.*","pelisplus2.*","pennlive.com","pentest.blog","pentruea.com","perisxxx.com","petguide.com","phimando.com","phimmoiaz.cc","photooxy.com","photopea.com","picbaron.com","picyield.com","pietsmiet.de","pig-fuck.com","pilibook.com","pinayflix.me","piratebayz.*","pisatoday.it","pittband.com","piximfix.com","pkw-forum.de","platinmods.*","play.1188.lv","play.max.com","play.nova.bg","play1002.com","player4u.xyz","playertv.net","playfront.de","playmogo.com","playstore.pw","playvids.com","plaza.chu.jp","plc4free.com","plusupload.*","pmvhaven.com","pogoda.wp.pl","poki-gdn.com","politico.com","polygamia.pl","pomofocus.io","ponsel4g.com","porn4fans.me","pornabcd.com","pornachi.com","porncomics.*","pornditt.com","pornfeel.com","pornfeet.xyz","pornflip.com","porngames.tv","porngrey.com","pornhat.asia","pornhdin.com","pornhits.com","pornhost.com","pornicom.com","pornleaks.in","pornlift.com","pornlore.com","pornluck.com","pornmoms.org","porno-tour.*","pornoaid.com","pornobae.com","pornoente.tv","pornohd.blue","pornotom.com","pornozot.com","pornpapa.com","porntape.net","porntrex.com","pornvibe.org","pornwatch.ws","pornyeah.com","pornyfap.com","pornzone.com","poscitechs.*","postazap.com","postimees.ee","powcloud.org","prensa.click","pressian.com","pricemint.in","prime4you.de","privacy.sexy","produsat.com","programme.tv","promipool.de","proplanta.de","prothots.com","proxyorb.com","ps2-bios.com","pugliain.net","pupupul.site","pussyspace.*","putlocker9.*","putlockerc.*","putlockers.*","px-cloud.net","pysznosci.pl","qashbits.com","qpython.club","quizrent.com","qvzidojm.com","r3owners.net","raidrush.net","rail-log.net","rajtamil.org","ranger5g.com","ranger6g.com","rapelust.com","rarepike.com","raulmalea.ro","rawmanga.top","rawstory.com","razzball.com","rbs.ta36.com","recipahi.com","recipenp.com","recording.de","reddflix.com","redecanais.*","redretti.com","remilf.xyz>>","repelisgoo.*","repretel.com","resplace.com","retire49.com","richhioon.eu","riotbits.com","ritzysex.com","rockmods.net","rolltide.com","romatoday.it","rome2rio.com","roms-hub.com","root-top.com","rosasidan.ws","rosefile.net","rot-blau.com","rotowire.com","rp-online.de","rtilinks.com","rubias19.com","rue89lyon.fr","ruidrive.com","s10forum.com","saablink.net","salidzini.lv","samfirms.com","satkurier.pl","savefrom.net","savegame.pro","savesubs.com","savevideo.me","scamalot.com","scotsman.com","seahawks.com","seeklogo.com","seireshd.com","senimovie.co","senmanga.com","senzuri.tube","servustv.com","sethphat.com","seuseriado.*","sex-pic.info","sexgames.xxx","sexgay18.com","sexroute.net","sexy-games.*","sexyhive.com","sfajacks.com","sgxnifty.org","shanurdu.com","sharedrive.*","sharetext.me","shemale6.com","shemedia.com","sheshaft.com","shrtslug.biz","sieradmu.com","silkengirl.*","sinonimos.de","siteflix.org","sitekeys.net","skinnyhq.com","skinnyms.com","slawoslaw.pl","slkworld.com","slreamplay.*","slutdump.com","slutmesh.net","smailpro.com","smallpdf.com","smcgaels.com","smgplaza.com","snlookup.com","sobatkeren.*","sodomojo.com","sofaflix.icu","solarmovie.*","sonixgvn.net","sortporn.com","sound-park.*","southfreak.*","sp-today.com","sp500-up.com","speedrun.com","spielfilm.de","spinoff.link","sport-97.com","sportico.com","sporting77.*","sportlemon.*","sportlife.es","sportnews.to","sportshub.to","sportskart.*","ssforums.com","starcima.com","stardeos.com","stardima.com","stayglam.com","steelers.com","stevivor.com","stimotion.pl","stre4mplay.*","stream18.net","streamango.*","streambee.to","streameast.*","streamhls.to","streampiay.*","streamtape.*","streamwish.*","strikeout.im","striphub.cam","stylebook.de","subtaboo.com","sunbtc.space","sunporno.com","superapk.org","superpsx.com","supervideo.*","supjav.com>>","supramkv.com","surfline.com","surrit.store","sushi-scan.*","sussytoons.*","suzihaza.com","suzylu.co.uk","svipvids.com","swiftload.io","synonyms.com","syracuse.com","system32.ink","tabering.net","tabooporn.tv","tacobell.com","tacoma4g.com","tagecoin.com","tajpoint.com","tamilprint.*","tamilyogis.*","tampabay.com","tanfacil.net","tapepops.com","tatabrada.tv","team-rcv.xyz","tech24us.com","tech4auto.in","techably.com","techmuzz.com","technons.com","technorj.com","techstage.de","techstwo.com","techtobo.com","techyinfo.in","techzed.info","teczpert.com","teenhost.net","teensark.com","teknorizen.*","telecinco.es","telegraaf.nl","telegram.com","teleriumtv.*","teluguflix.*","teraearn.com","terashare.co","terashare.me","tespedia.com","testious.com","theblank.net","thecomet.net","theconomy.me","thedaddy.*>>","thefmovies.*","thegamer.com","theherta.com","thehindu.com","thekickass.*","thelinkbox.*","themezon.net","theonion.com","theproxy.app","thertstv.com","thesleak.com","thesukan.net","thesun.co.uk","thevalley.fm","theverge.com","threezly.com","thuglink.com","thurrott.com","tierfans.net","tieulam.info","tigernet.com","tik-tok.porn","timestamp.fr","tinypass.com","tioanime.com","tipranks.com","tnaflix.asia","tntdrama.com","tokuzl.net>>","topeuropix.*","topkickass.*","topspeed.com","topstreams.*","torture1.net","trahodom.com","traingon.top","trendyol.com","tresdaos.com","trustnet.com","truthnews.de","truyenvn.dev","tryboobs.com","ts-mpegs.com","tsmovies.com","tubedupe.com","tubewolf.com","tubxporn.com","tucinehd.com","turbobit.net","turbovid.vip","turkdown.com","turkrock.com","tusfiles.com","tv3monde.com","tvappapk.com","tvasports.ca","tvdigital.de","tvnow247.top","tvpclive.com","tvtropes.org","tweakers.net","twister.porn","tz7z9z0h.com","u-s-news.com","u26bekrb.fun","udoyoshi.com","uhdwalls.com","ukchat.co.uk","ukdevilz.com","ukigmoch.com","ultraten.net","umagame.info","umogames.com","unitystr.com","up-4ever.net","upload18.com","uploadbox.io","uploadmx.com","uploads.mobi","uploadvr.com","upshrink.com","uptomega.net","ur-files.com","usatoday.com","usaxtube.com","userupload.*","usp-forum.de","utahutes.com","utaitebu.com","utakmice.net","utsports.com","uur-tech.net","uwatchfree.*","veganinja.hu","vegas411.com","vibehubs.com","videofilms.*","videojav.com","videos-xxx.*","videovak.com","vidnest.live","vidsaver.net","vidsonic.net","vidsrc.click","viidshar.com","vijviral.com","vikiporn.com","violablu.net","vipporns.com","visorsmr.com","vivasexe.com","vocalley.com","voirseries.*","volokit2.com","voznovel.com","vr.pornhat.*","walftech.com","warddogs.com","warezcdn.lat","wargamer.com","watchmovie.*","watchmygf.me","watchnow.fun","watchop.live","watchporn.cc","watchporn.to","watchtvchh.*","way2movies.*","web2.0calc.*","webcams.casa","webnovel.com","webxmaza.com","weerplaza.nl","westword.com","whatgame.xyz","whathifi.com","whatsapp.com","whyvpn.my.id","wikifeet.com","wikirise.com","wildsnow.com","winboard.org","winfuture.de","winhance.net","winlator.com","wishfast.top","wispbyte.com","withukor.com","wohngeld.org","wolfstream.*","worldaide.fr","worldsex.com","writedroid.*","wspinanie.pl","www.google.*","wyborcza.biz","x-video.tube","xemphim1.top","xfantazy.com","xfantazy.org","xhaccess.com","xhadult2.com","xhadult3.com","xhamster.com","xhamster10.*","xhamster11.*","xhamster12.*","xhamster13.*","xhamster14.*","xhamster15.*","xhamster16.*","xhamster17.*","xhamster18.*","xhamster19.*","xhamster20.*","xhamster42.*","xhamster46.*","xhdate.world","xpornium.net","xsexpics.com","xteensex.net","xvideos.name","xvideos2.com","xxporner.com","xxxfiles.com","xxxhdvideo.*","xxxonline.cc","xxxpicss.com","xxxputas.net","xxxshake.com","xxxstream.me","yabiladi.com","yaoiscan.com","yggtorrent.*","yhocdata.com","ynk-blog.com","yogranny.com","you-porn.com","yourlust.com","yts-subs.com","yts-subs.net","ytube2dl.com","yuvideos.com","zealtyro.com","zehnporn.com","zenradio.com","zhlednito.cz","zilla-xr.xyz","zimabdko.com","zone.msn.com","zootube1.com","zplayer.live","zxcprime.icu","01234movies.*","10play.com.au","111.90.150.10","111.90.151.26","111movies.com","123gostream.*","123movies.net","123moviesgo.*","123movieshd.*","123moviesla.*","123moviesme.*","123movieweb.*","123multihub.*","185.53.88.104","185.53.88.204","186.2.175.5>>","190.115.18.20","1xxx-tube.com","247sports.com","2girls1cup.ca","30kaiteki.com","360news4u.net","38.242.194.12","3dhentai.club","4download.net","4drumkits.com","4filmyzilla.*","4horlover.com","4meplayer.com","4movierulz1.*","4runner6g.com","560pmovie.com","5movierulz2.*","6hiidude.gold","7fractals.icu","7misr4day.com","7movierulz1.*","7moviesrulz.*","7vibelife.com","94.103.83.138","9ketsuki.info","abczdrowie.pl","abendblatt.de","abseits-ka.de","acusports.com","acutetube.net","adblocktape.*","advantien.com","advertape.net","aha-music.com","ainonline.com","aitohuman.org","ajt.xooit.org","akcartoons.in","albania.co.il","alexbacher.fr","alimaniac.com","allitebooks.*","allusione.org","alohatube.xyz","alueviesti.fi","ambonkita.com","angelfire.com","angelgals.com","anihdplay.com","animecast.net","animefever.cc","animeflix.ltd","animefreak.to","animeheaven.*","animenexus.in","animesite.net","animesup.info","animetoast.cc","animeunity.cv","animeworld.ac","animeworld.tv","animeyabu.net","animeyabu.org","animeyubi.com","anitube22.vip","aniworld.to>>","anonyviet.com","anusling.info","aogen-net.com","appteka.store","archive.today","archivebate.*","archlinux.org","archpaper.com","areabokep.com","areamobile.de","areascans.net","areatopik.com","arenascan.com","arenavision.*","arhplyrics.in","ariestube.com","ark-unity.com","arldeemix.com","artesacro.org","arti-flora.nl","artribune.com","asianboy.fans","asianhdplay.*","asianlbfm.net","asiansex.life","asiaontop.com","askattest.com","asssex-hd.com","astroages.com","astronews.com","at.wetter.com","audiotag.info","audiotrip.org","austiblox.net","auto-data.net","auto-swiat.pl","autobytel.com","autoembed.app","autoextrem.de","autofrage.net","autoguide.com","autoscout24.*","autosport.com","autotrader.nl","autotrader.pl","avnetwork.com","avnsgames.com","avpgalaxy.net","azcentral.com","b-bmovies.com","babakfilm.com","babepedia.com","babestube.com","babytorrent.*","baddiehub.com","beasttips.com","beegsexxx.com","besargaji.com","bestgames.com","beverfood.com","biftutech.com","bikeradar.com","bikerszene.de","bikerumor.com","bilasport.net","bilinovel.com","billboard.com","bimshares.com","bingsport.xyz","bitcosite.com","bitfaucet.net","bitlikutu.com","bitview.cloud","bitwarden.com","bizdustry.com","blasensex.com","blog.40ch.net","blograffo.net","blurayufr.cam","bokugents.com","bolly2tolly.*","bollymovies.*","boobgirlz.com","bootyexpo.net","boxylucha.com","boystube.link","bravedown.com","bravoporn.com","brawlhalla.fr","breitbart.com","breznikar.com","brighteon.com","brocoflix.com","brocoflix.xyz","bshifast.live","buffsports.io","buffstreams.*","buienalarm.be","buienalarm.nl","bustyfats.com","buydekhke.com","bymichiby.com","call4cloud.nl","camarchive.tv","camdigest.com","camgoddess.tv","camvideos.org","camwhorestv.*","camwhoria.com","canlikolik.my","cantonrep.com","capo6play.com","caravaning.de","cardshare.biz","carryflix.com","carryflix.icu","carscoops.com","cat-a-cat.net","cat3movie.org","cbsnews.com>>","ccthesims.com","cdiscount.com","celeb.gate.cc","celemusic.com","ceramic.or.kr","ceylonssh.com","cg-method.com","cgcosplay.org","chapteria.com","chataigpt.org","cheatcloud.cc","cheater.ninja","cheatsquad.gg","chevalmag.com","chieftain.com","chihouban.com","chikonori.com","chimicamo.org","chloeting.com","cima100fm.com","cinecalidad.*","cinefreak.net","cinema.com.my","cinemabaz.com","cinemitas.org","civitai.green","claimbits.net","claudelog.com","claydscap.com","clickhole.com","cloudvideo.tv","cloudwish.xyz","cmsdetect.com","cmtracker.net","cnnamador.com","cockmeter.com","cocomanga.com","code2care.org","codeastro.com","codesnail.com","coinbaby8.com","coinfaucet.io","coinlyhub.com","comedyshow.to","comexlive.org","comparili.net","computer76.ru","condorsoft.co","configspc.com","cooksinfo.com","coolporno.net","corrector.app","cotemaison.fr","crackcodes.in","crackevil.com","crackfree.org","crazyporn.xxx","crazyshit.com","crazytoys.xyz","cricket12.com","criollasx.com","criticker.com","crocotube.com","crotpedia.net","crypto4yu.com","cryptonor.xyz","cryptorank.io","cuisineaz.com","cumlouder.com","cybermania.ws","cyklobazar.cz","czterykaty.pl","daddylive.*>>","daddylivehd.*","dailymail.com","dailynews.com","dailypaws.com","dailyrevs.com","dandanzan.top","dankmemer.lol","datavaults.co","daveockop.com","dbusports.com","dcleakers.com","ddd-smart.net","decmelfot.xyz","deichstube.de","deluxtube.com","demae-can.com","dengarden.com","denofgeek.com","depvailon.com","derusblog.com","descargasok.*","desertsun.com","desicinema.se","desifakes.com","desijugar.net","desimmshd.com","desolate.zone","dfilmizle.com","dic.pixiv.net","dickclark.com","dinnerexa.com","dipprofit.com","dirtyship.com","diskizone.com","dl-protect1.*","dlapk4all.com","dldokan.store","dlhe-videa.sk","dlstreams.*>>","doctoraux.com","dongknows.com","donkparty.com","doomovie-hd.*","dooodster.com","doramasyt.com","dorawatch.net","douxporno.com","downloader.is","downloadhub.*","dr-farfar.com","dragontea.ink","dramafren.com","dramafren.org","dramavideo.se","drivelinks.me","drivenime.com","drop.download","dropdrive.rip","dubaitime.net","durtypass.com","e-monsite.com","eatsmarter.de","ebonybird.com","ebook-hell.to","ebook3000.com","ebooksite.org","edealinfo.com","edukamer.info","egitim.net.tr","elespanol.com","embdproxy.xyz","embed.scdn.to","embedgram.com","embedplayer.*","embedrise.com","embedseek.xyz","embedwish.com","empleo.com.uy","emueagles.com","encurtads.net","encurtalink.*","enjoyfuck.com","entenpost.com","entireweb.com","ephoto360.com","epochtimes.de","eporner.video","eramuslim.com","erospots.info","eroticity.net","erreguete.gal","eurogamer.net","ev3forums.com","expansion.com","express.co.uk","extratipp.com","f150gen14.com","familyporn.tv","fanfiktion.de","fangraphs.com","fantasiku.com","fapomania.com","faresgame.com","farodevigo.es","fastcars1.com","fembed9hd.com","fetishtube.cc","file-upload.*","filegajah.com","filehorse.com","filemooon.top","filespace.com","filmeseries.*","filmibeat.com","filmlinks4u.*","filmy4wap.uno","filmyporno.tv","filmyworlds.*","finanse.wp.pl","findheman.com","firescans.xyz","firestream.to","firmwarex.net","firstpost.com","fitness.wp.pl","fivemturk.com","flexxporn.com","flix-wave.lol","flixlatam.com","flyplayer.xyz","fmoviesfree.*","fontyukle.net","footeuses.com","footyload.com","forexforum.co","forlitoday.it","forum.dji.com","fossbytes.com","fosslinux.com","fotoblogia.pl","foxaholic.com","foxsports.com","foxtel.com.au","frauporno.com","free.7hd.club","freedom3d.art","freeflix.info","freegames.com","freeiphone.fr","freeomovie.to","freeporn8.com","freeshot.live","freexcafe.com","freexmovs.com","freshscat.com","freyalist.com","fromwatch.com","fsicomics.com","fsl-stream.lu","fsportshd.net","fuck-beeg.com","fuck-xnxx.com","fuckingfast.*","fucksporn.com","fullassia.com","fullhdxxx.com","funandnews.de","fussball.news","futurezone.de","fztvseries.ng","galesburg.com","gamearter.com","gamefront.com","gamelopte.com","gamereactor.*","games.bnd.com","games.qns.com","gamesider.com","gamesite.info","gamesmain.xyz","gamezhero.com","gamovideo.com","garoetpos.com","gatasdatv.com","gayboyshd.com","gaysearch.com","generate.plus","geosaitebi.tv","gesundheit.de","getintopc.com","getpaste.link","getpczone.com","gfsvideos.com","ghscanner.com","gipfelbuch.ch","girlnude.link","girlydrop.com","gkstreams.*>>","globalnews.ca","globalrph.com","globalssh.net","globlenews.in","go.linkify.ru","gobobcats.com","gogoanimetv.*","gogoplay1.com","gogoplay2.com","gohuskies.com","gol245.online","goldderby.com","gomaainfo.com","gomoviestv.to","goupstate.com","govandals.com","grabpussy.com","grantorrent.*","graphicux.com","greatnass.com","greensmut.com","gry-online.pl","gsmturkey.net","guardaserie.*","guessthe.game","gutefrage.net","gutekueche.at","gwiazdy.wp.pl","gwusports.com","haaretz.co.il","hailstate.com","hairytwat.org","hamhigh.co.uk","hancinema.net","haonguyen.top","haoweichi.com","harimanga.com","harzkurier.de","hb-nippon.com","hdgayporn.net","hdmoviefair.*","hdmoviehubs.*","hdmovieplus.*","hdmovies2.org","hdtubesex.net","heatworld.com","heimporno.com","hellabyte.one","hellenism.net","hellporno.com","hentai-ia.com","hentaicop.com","hentaihaven.*","hentaikai.com","hentaimama.tv","hentaipaw.com","hentairead.io","hentaiyes.com","hertsad.co.uk","herzporno.net","heutewelt.com","hexupload.net","hiddenleaf.to","hifi-forum.de","hihihaha1.xyz","hikvision.com","hilites.today","hillsdale.net","hindimovies.*","hindinest.com","hindishri.com","hindisink.com","hindisite.net","hispasexy.org","hitsports.pro","hlsplayer.top","hobbykafe.com","hogtiehub.com","holaporno.xxx","holymanga.net","hornbunny.com","hornyfanz.com","hosttbuzz.com","hostzteam.com","hotntubes.com","hotpress.info","howtogeek.com","hqmaxporn.com","hqpornero.com","hqsex-xxx.com","htmlgames.com","hulkshare.com","hurawatchz.to","hutchnews.com","hypebeast.com","hyperdebrid.*","iammagnus.com","iceland.co.uk","ichberlin.com","icy-veins.com","ievaphone.com","iflixmovies.*","ifreefuck.com","igg-games.com","ikarianews.gr","ikz-online.de","ilpiacenza.it","imagehaha.com","imagenpic.com","imgcredit.xyz","imgouskel.sbs","imgwallet.com","imleagues.com","indianyug.com","indiewire.com","ineedskin.com","inextmovies.*","infidrive.net","inhabitat.com","instagram.com","instalker.org","installer.dev","interfans.org","investing.com","iogames.space","ipalibrary.me","iptvpulse.top","italpress.com","itdmusics.com","itdmusicy.com","itmaniatv.com","itopmusic.com","jagoanssh.com","jameeltips.us","japanxxx.asia","jav-forum.com","jav101.online","javenglish.cc","javguard.club","javhdporn.com","javhdporn.net","javleaked.com","javmobile.net","javplayer.com","javporn18.com","javsaga.ninja","javstream.com","javsubbed.xyz","javsunday.com","jaysndees.com","jazzradio.com","jellynote.com","jennylist.xyz","jesseporn.xyz","jetbrains.com","jiocinema.com","jipinsoft.com","jizzberry.com","jk-market.com","jkdamours.com","jlaforums.com","jncojeans.com","jobzhub.store","joongdo.co.kr","jpscan-vf.com","jptorrent.org","juegos.as.com","jumboporn.xyz","justjared.com","justpaste.top","justwatch.com","juventusfc.hu","k12reader.com","kacengeng.com","kakiagune.com","kalileaks.com","kanald.com.tr","kangkimin.com","katdrive.link","katestube.com","katmoviefix.*","kayoanime.com","kckingdom.com","kenta2222.com","kfapfakes.com","kfrfansub.com","kicaunews.com","kickcharm.com","kiplinger.com","kissasian.*>>","kitsapsun.com","klaustube.com","klikmanga.com","klykradio.com","kobieta.wp.pl","komunikaty.pl","koreanbj.club","korsrt.eu.org","kotanopan.com","kpopjjang.com","ksiazki.wp.pl","ksusports.com","kuchnia.wp.pl","kumascans.com","kupiiline.com","kurashiru.com","kuronavi.blog","laptopmag.com","laptrinhx.com","latinabbw.xyz","latinlucha.es","laurasia.info","lavoixdux.com","law101.org.za","learn-cpp.org","learnclax.com","lecceprima.it","leccotoday.it","leermanga.net","leinetal24.de","letmejerk.com","letras.mus.br","lewdstars.com","liberation.fr","liiivideo.com","likemanga.ink","lilymanga.net","ling-online.*","link4rev.site","linkfinal.com","linkshortx.in","linkspaid.com","linovelib.com","linuxhint.com","lippycorn.com","listeamed.net","litecoin.host","litonmods.com","liveonsat.com","livestreams.*","liveuamap.com","livingetc.com","loanbixby.com","lolcalhost.ru","lolhentai.net","longfiles.com","lookmovie2.to","lootlemon.com","loptelink.com","lordpremium.*","love4porn.com","lovetofu.cyou","lowellsun.com","lrtrojans.com","lsusports.net","ludigames.com","lulacloud.com","lustfocus.net","lustholic.com","lusttaboo.com","lustylist.com","m.viptube.com","m.youtube.com","macrumors.com","macserial.com","madamnazar.io","magesypro.com","mailnesia.com","mailocal2.xyz","mainbabes.com","mainlinks.xyz","mainporno.com","makeuseof.com","mamochki.info","manga-tube.me","manga18fx.com","mangaball.com","mangabats.com","mangacrab.com","mangacrab.org","mangadass.com","mangafreak.me","mangahere.onl","mangakoma01.*","mangalist.org","mangaread.org","mangasite.org","mangoporn.net","manhastro.com","manhastro.net","manhuatop.org","manhwatop.com","manofadan.com","map.naver.com","massgrave.dev","math-aids.com","mathcrave.com","mathebibel.de","mathsspot.com","maxegatos.net","maz-online.de","mconverter.eu","md3b0j6hj.com","mdfx9dc8n.net","mdy48tn97.com","medebooks.xyz","mediafire.com","mediamarkt.be","mediamarkt.de","mediapason.it","medihelp.life","mega-dvdrip.*","megagames.com","megane.com.pl","megawarez.org","megawypas.com","meineorte.com","meinestadt.de","memedroid.com","menshealth.de","metalflirt.de","meteocity.com","meteopool.org","meteovista.be","metrolagu.cam","mettablog.com","meuanime.info","mexicogob.com","mhdsportstv.*","mhdtvsports.*","microsoft.com","miiixdrop.net","milfnut.com>>","minhatela.xyz","miohentai.com","mirrorace.com","missav123.com","missav888.com","mitedrive.com","mixdrop21.net","mixdrop23.net","mixdropjmk.pw","mjakmama24.pl","mmastreams.me","mmorpg.org.pl","mobdi3ips.com","mobdropro.com","modelisme.com","momxxxsex.com","moneyhouse.ch","moneyweek.com","monstream.org","monzatoday.it","moonquill.com","moovitapp.com","moozpussy.com","moregirls.org","morencius.com","morgenpost.de","mosttechs.com","motive213.com","motofan-r.com","motor-talk.de","motorbasar.de","motortests.de","moviedekho.in","moviefone.com","moviehaxx.pro","moviejones.de","movielinkbd.*","moviepilot.de","movieping.com","movierulzhd.*","moviesdaweb.*","moviesite.app","moviesverse.*","moviexxx.mobi","mp3-gratis.it","mp3fusion.net","mp3juices.icu","mp4mania1.net","mp4upload.com","mrpeepers.net","mtech4you.com","mtg-print.com","mtvuutiset.fi","multicanais.*","musicsite.biz","musikradar.de","mustang6g.com","mustang7g.com","mydomaine.com","myfernweh.com","myflixertv.to","myhindigk.com","myhomebook.de","myicloud.info","myrecipes.com","myshopify.com","mysostech.com","mythvista.com","myvidplay.com","myvidster.com","myyouporn.com","naijahits.com","nakastream.tv","nakenprat.com","napolipiu.com","nastybulb.com","nation.africa","natomanga.com","naturalbd.com","nbcsports.com","ncdexlive.org","needrombd.com","neilpatel.com","nekolink.site","nekopoi.my.id","nelomanga.net","neoseeker.com","nesiaku.my.id","netcinebs.lat","netnaijas.com","nettiauto.com","neuepresse.de","neurotray.com","nevcoins.club","neverdims.com","newportri.com","newschief.com","newstopics.in","newyorker.com","newzjunky.com","nexusgames.to","nexusmods.com","nflstreams.me","nhvnovels.com","nicematin.com","nicomanga.com","nihonkuni.com","nin10news.com","nlcosplay.com","noblocktape.*","noikiiki.info","noor-book.com","nordbayern.de","notevibes.com","nousdecor.com","nouvelobs.com","novamovie.net","novelcrow.com","novelroom.net","novizer.com>>","nsfwalbum.com","nsfwhowto.xyz","nudegista.com","nudistube.com","nuhuskies.com","nukibooks.com","nupload.top>>","nuviatoon.com","nvimfreak.com","nwemail.co.uk","nwusports.com","oakridger.com","odiadance.com","odiafresh.com","officedepot.*","ogoplayer.xyz","ohmybrush.com","ojogos.com.br","okhatrimaza.*","oklahoman.com","onemanhua.com","onlinegdb.com","onlyssh.my.id","op-marburg.de","openloadmov.*","openlua.cloud","openrouter.ai","ostreaming.tv","otakuporn.com","otonanswer.jp","ottawasun.com","ovcsports.com","owlsports.com","ozulscans.com","packageer.com","padovaoggi.it","pagalfree.com","pagalmovies.*","pagalworld.us","paidnaija.com","paipancon.com","panuvideo.com","paolo9785.com","parisporn.org","parmatoday.it","pasteboard.co","pastelink.net","patchsite.net","pawastreams.*","pc-builds.com","pc-magazin.de","peacocktv.com","peladas69.com","peliculas24.*","pelisflix20.*","pelisgratis.*","pelismart.com","pelisplusgo.*","pelisplushd.*","pelisplusxd.*","penterosa.lat","perplexity.ai","pervclips.com","pg-wuming.com","phimfun.net>>","pianokafe.com","pic-upload.de","pichaloca.com","pics-view.com","pienovels.com","pinterest.com","piraproxy.app","pirateproxy.*","pitchfork.com","pkbiosfix.com","pkproject.net","plattformj.ch","play.aetv.com","player.stv.tv","player4me.vip","playfmovies.*","playpaste.com","plugincim.com","pocketnow.com","poco.rcccn.in","pokemundo.com","polska-ie.com","popcorntime.*","porn4fans.com","pornbaker.com","pornbimbo.com","pornblade.com","pornborne.com","pornchimp.com","porncomics.me","porncoven.com","porndollz.com","porndrake.com","pornfelix.com","pornfuzzy.com","pornloupe.com","pornmonde.com","pornoaffe.com","pornobait.com","pornocomics.*","pornoeggs.com","pornohaha.com","pornohans.com","pornohelm.com","pornokeep.com","pornoleon.com","pornomico.com","pornonline.cc","pornonote.pro","pornproxy.app","pornproxy.art","pornretro.xyz","pornslash.com","porntopic.com","porntube18.cc","posterify.net","pourcesoir.in","povaddict.com","powforums.com","pravda.com.ua","pregledaj.net","pressplay.cam","pressplay.top","prignitzer.de","primeflix.*>>","primewire.*>>","proboards.com","produktion.de","promiblogs.de","prostoporno.*","protestia.com","protopage.com","pureleaks.net","pussy-hub.com","pussyspot.net","putlockertv.*","puzzlefry.com","pvpoke-re.com","pygodblog.com","quesignifi.ca","quicasting.it","quickporn.net","rainytube.com","rakuten.co.jp","ranourano.xyz","rbscripts.net","read.amazon.*","readingbd.com","realbooru.com","realhomes.com","realmadryt.pl","recaptcha.net","rechtslupe.de","recordnet.com","redhdtube.xxx","redketchup.io","redsexhub.com","reliabletv.me","repelisgooo.*","restorbio.com","reviewdiv.com","ridvanmau.com","riggosrag.com","rocdacier.com","rockradio.com","rojadirecta.*","romsgames.net","romspedia.com","rossoporn.com","roystream.com","rufiiguta.com","rule34.jp.net","rumbunter.com","ruyamanga.com","s.sseluxx.com","saabscene.com","sagewater.com","sarapbabe.com","sarforums.com","sassytube.com","savefiles.com","scatkings.com","scimagojr.com","scrapywar.com","scrolller.com","selfhostt.com","sendspace.com","seneporno.com","sensacine.com","seriesite.net","set.seturl.in","sexbixbox.com","sexbox.online","sexdicted.com","sexmazahd.com","sexmutant.com","sextube-6.com","sexyscope.net","sexytrunk.com","sfastwish.com","sfirmware.com","shameless.com","share.hntv.tv","share1223.com","sharemods.com","sharkfish.xyz","shemaleup.net","short-fly.com","shortlinkto.*","shortlist.com","shortnest.com","shortpaid.com","shorttrick.in","shownieuws.nl","shroomers.app","simana.online","simplebits.io","simpmusic.org","sitefilme.com","sitegames.net","skymovieshd.*","slotforum.com","smartworld.it","smashkarts.io","snackfora.com","snapwordz.com","socigames.com","softcobra.com","softfully.com","solarmovie.id","solarmovies.*","solotrend.net","songfacts.com","sosovalue.com","spankbang.com","spankbang.mov","sparktalk.com","speedporn.net","speedtest.net","speedwake.com","speedweek.com","speypages.com","spfutures.org","spokesman.com","spontacts.com","sportbar.live","sportlemons.*","sportlemonx.*","sportowy24.pl","sportsbite.cc","sportsembed.*","sportsnest.co","sportsrec.com","sportweb.info","spotsaver.net","spring.org.uk","sr20forum.com","srtforums.com","ssyoutube.com","stagemilk.com","stalkface.com","startseite.to","statesman.com","stereogum.com","steyrclub.com","stock-rom.com","str8ongay.com","strand-co.com","stre4mpay.one","stream-69.com","stream4free.*","streambtw.com","streamcash.to","streamcloud.*","streamfree.to","streamhd247.*","streamobs.net","streampoi.com","streamsport.*","streamta.site","streamtp1.com","streamvid.dev","streamvid.net","strefaagro.pl","stripecdn.com","striptube.net","stylist.co.uk","subtitles.cam","subtorrents.*","suedkurier.de","sulleiman.com","superstream.*","supforums.com","sv-portal.com","swisscows.com","switch520.com","sylverkat.com","sysguides.com","szexkepek.net","szexvideok.hu","t-rocforum.de","tab-maker.com","taboodude.com","taigoforum.de","talksport.com","tamilarasan.*","tamilguns.org","tapenoads.com","tatsublog.com","techacode.com","techbixby.com","techclips.net","techdriod.com","techilife.com","technofino.in","techradar.com","techrecur.com","techybuff.com","techyrick.com","teenvogue.com","tehnotone.com","teknisitv.com","temp-mail.lol","temp-mail.org","tempumail.com","tennis.stream","ternitoday.it","terrylove.com","testsieger.de","texastech.com","theintell.com","thejournal.ie","thelayoff.com","theledger.com","thememypc.net","thenation.com","thespruce.com","thestar.co.uk","thestreet.com","thetemp.email","thethings.com","thetravel.com","theuser.cloud","theweek.co.uk","thichcode.net","thiepmung.com","thotpacks.xyz","thotslife.com","thoughtco.com","tierlists.com","timescall.com","tinyzonetv.cc","tinyzonetv.se","tiz-cycling.*","tmohentai.com","to-travel.net","tok-thots.com","tokopedia.com","tokuzilla.net","tomsguide.com","topwwnews.com","torgranate.de","torrentz2eu.*","torupload.com","totalcsgo.com","totaldebrid.*","tourporno.com","towerofgod.me","trade2win.com","trailerhg.xyz","trangchu.news","tranimaci.com","transfaze.com","transflix.net","transtxxx.com","travelbook.de","tribeclub.com","tricksplit.io","trigonevo.com","trilltrill.jp","trimbloat.com","tripsavvy.com","tsubasatr.org","tubehqxxx.com","tubemania.org","tubereader.me","tudigitale.it","tudotecno.com","tukipasti.com","tunabagel.net","tunemovie.fun","turkleech.com","turtle4up.top","tutcourse.com","twink-hub.com","twitchcdn.net","twojeip.wp.pl","twstalker.com","txxxporn.tube","uberhumor.com","ubuntudde.com","udemyking.com","udinetoday.it","uhcougars.com","uicflames.com","unkrillion.io","unlockxh4.com","unnuetzes.com","unterhalt.net","up4stream.com","upfilesgo.com","uploadgig.com","uptoimage.com","urgayporn.com","utrockets.com","uwbadgers.com","vectorizer.io","vegamoviese.*","veoplanet.com","verhentai.top","vermoegen.org","vibestreams.*","vibraporn.com","vid-guard.com","vidaextra.com","videoplayer.*","vidora.stream","vidspeeds.com","vidstream.pro","viefaucet.com","villanova.com","vintagetube.*","vipergirls.to","vipserije.com","vipstand.pm>>","visionias.net","visnalize.com","vkrovatku.com","voidtruth.com","voiranime1.fr","voirseries.io","vosfemmes.com","vpntester.org","vstplugin.net","vuinsider.com","w3layouts.com","wallpaper.com","waploaded.com","warezsite.net","watch.plex.tv","watchdirty.to","watchluna.com","watchmovies.*","watchseries.*","watchsite.net","watchtv24.com","wdpglobal.com","weatherwx.com","weeronline.nl","weirdwolf.net","wendycode.com","westmanga.org","wetpussy.sexy","wg-gesucht.de","whoreshub.com","whtimes.co.uk","widewifes.com","wikipedia.org","wikipekes.com","wikitechy.com","willcycle.com","windowspro.de","wkusports.com","wlz-online.de","wmagazine.com","wmoviesfree.*","wonderapk.com","wordshake.com","world4ufree.*","worldfree4u.*","worldsports.*","worldstar.com","wowescape.com","wunderweib.de","wvusports.com","www.amazon.de","www.seznam.cz","www.twitch.tv","www.yahoo.com","x-fetish.tube","x-videos.name","xanimehub.com","xhbranch5.com","xhchannel.com","xhlease.world","xhplanet1.com","xhplanet2.com","xhvictory.com","xhwebsite.com","xmovies08.org","xoxocomic.com","xrivonet.info","xsportbox.com","xsportshd.com","xxvideoss.org","xxx-image.com","xxxbunker.com","xxxcomics.org","xxxfree.watch","xxxhothub.com","xxxscenes.net","xxxvideo.asia","xxxvideor.com","y2meta-uk.com","yachtrevue.at","yandexcdn.com","yaoiotaku.com","ycongnghe.com","yesmovies.*>>","yesmovies4u.*","yeswegays.com","ymp4.download","yogitimes.com","youjizzz.club","youlife24.com","youngleak.com","youpornfm.com","youtubeai.com","yoyofilmeys.*","yt1s.com.co>>","yumekomik.com","zamundatv.com","zekamashi.net","zerotopay.com","zigforums.com","zinkmovies.in","zmamobile.com","zoompussy.com","zorroplay.xyz","111.90.141.252","111.90.150.149","111.90.159.132","1111fullwise.*","123animehub.cc","123moviefree.*","123movierulz.*","123movies4up.*","123moviesd.com","123movieshub.*","185.193.17.214","188.166.182.72","18girlssex.com","1cloudfile.com","1pack1goal.com","1primewire.com","1shortlink.com","1stkissmanga.*","3gpterbaru.com","3rabsports.com","4everproxy.com","69hoshudaana.*","69teentube.com","ab.nanacdn.com","absolugirl.com","absolutube.com","admiregirls.su","adnan-tech.com","adsafelink.com","agedvideos.com","airsextube.com","akumanimes.com","akutsu-san.com","alexsports.*>>","alimaniacky.cz","allbbwtube.com","allcalidad.app","allcelebs.club","allmovieshub.*","allosoccer.com","allpremium.net","allrecipes.com","alluretube.com","allwpworld.com","almezoryae.com","alphaporno.com","amanguides.com","amateurfun.net","amateurporn.co","ancensored.com","anconatoday.it","androgamer.org","ani-stream.com","anime4mega.net","animeblkom.net","animefire.info","animefire.plus","animeheaven.ru","animeindo.asia","animeshqip.org","animespank.com","animesvision.*","anonymfile.com","anyxvideos.com","aozoraapps.net","app.cekresi.me","arab4media.com","arabincest.com","arabxforum.com","arealgamer.org","ariversegl.com","armyranger.com","articlebase.pk","artoffocas.com","ashemaletube.*","ashemaletv.com","asianwatch.net","askpaccosi.com","askushowto.com","assesphoto.com","astro-seek.com","atlantic10.com","autocentrum.pl","autopareri.com","av1encodes.com","b3infoarena.in","balkanteka.net","bamahammer.com","bantenexis.com","batmanstream.*","battleboats.io","bbwfuckpic.com","bcanepaltu.com","bcsnoticias.mx","bdsmstreak.com","bdsomadhan.com","beegvideoz.com","benzinpreis.de","bergwelten.com","best18porn.com","bestofarea.com","betaseries.com","bgmiesports.in","bharian.com.my","bidersnotu.com","bildderfrau.de","bingotingo.com","bit-shares.com","bitcotasks.com","bitcrypto.info","bittukitech.in","blackcunts.org","blocklayer.com","blowjobgif.net","bluedollar.net","boersennews.de","bolly-tube.com","bollywoodx.org","bonappetit.com","bonstreams.net","boobieblog.com","boobsradar.com","boobsrealm.com","boredgiant.com","boxaoffrir.com","brainknock.net","bravoteens.com","bravotube.asia","brulosophy.com","btcadspace.com","btvnovinite.bg","buccaneers.com","buchstaben.com","businessua.com","bustmonkey.com","bustybloom.com","bysefujedu.com","bysejikuar.com","byseqekaho.com","byseraguci.com","bysesukior.com","bysetayico.com","cacfutures.org","cadenadial.com","calculate.plus","calgarysun.com","camgirlbay.net","camgirlfap.com","camsstream.com","canalporno.com","canirungta.com","caracol.com.co","cardscanner.co","carrnissan.com","casertanews.it","cdn.gledaitv.*","celebjihad.com","celebretea.com","celebwhore.com","cellmapper.net","cesenatoday.it","cg-gamespc.net","chachocool.com","chart.services","chatgptfree.ai","chaturflix.cam","cheatermad.com","chietitoday.it","christitus.com","cincinnati.com","cine-calidad.*","cinelatino.net","cinemalibero.*","cinepiroca.com","claimcrypto.cc","claimlite.club","clasicotas.org","clicknupload.*","clipartmax.com","cloudflare.com","cloudhostt.com","cloudvideotv.*","cntraveler.com","codeandkey.com","coloradoan.com","comdotgame.com","comicsarmy.com","comingsoon.net","comixzilla.com","commanders.com","compromath.com","comunio-cl.com","convert2mp3.cx","coolrom.com.au","copyseeker.net","courseboat.com","coverapi.space","coverapi.store","cpu-monkey.com","crackshash.com","cracksports.me","crazygames.com","crazyvidup.com","creebhills.com","crichdplays.ru","cricwatch.io>>","croq-kilos.com","crunchyscan.fr","crypt.cybar.to","cryptonetos.ru","cryptstream.de","csgo-ranks.com","cuckoldsex.net","curseforge.com","cwtvembeds.com","cyberscoop.com","czechvideo.org","daddylive.link","dafreeporn.com","dagensnytt.com","daily-jeff.com","dailycomet.com","dailylocal.com","dailyworld.com","dallasnews.com","dansmovies.com","daotranslate.*","daxfutures.org","dayuploads.com","ddwloclawek.pl","decompiler.com","defenseone.com","delcotimes.com","derstandard.at","derstandard.de","desicinema.org","desicinemas.pk","designbump.com","desiremovies.*","desktophut.com","devdrive.cloud","deviantart.com","devuploads.com","diampokusy.com","dicariguru.com","dieblaue24.com","digipuzzle.net","direct-cloud.*","dirtytamil.com","disneyplus.com","dobletecno.com","dodgersway.com","dogsexporn.net","donegallive.ie","doseofporn.com","dotesports.com","dotfreesex.com","dotfreexxx.com","doujinnote.com","dowfutures.org","downloadming.*","drakecomic.com","dreamfancy.org","duniailkom.com","dvdgayporn.com","dvdporngay.com","e123movies.com","easytodoit.com","eatingwell.com","ebooksyard.com","ecacsports.com","echo-online.de","ed-protect.org","eddiekidiw.com","eftacrypto.com","elaoffcial.com","elcorreoweb.es","electomania.es","elitegoltv.org","elitetorrent.*","elnacional.cat","emailnator.com","embedorigin.cc","embedsports.me","embedstream.me","emojipedia.org","empire-anime.*","emturbovid.com","emugameday.com","enryumanga.com","ensuretips.com","epicstream.com","epicurious.com","ericdraken.com","erinsakura.com","erokomiksi.com","eroprofile.com","esgentside.com","esportivos.fun","este-walks.net","estrenosflix.*","estrenosflux.*","ethiopia.co.il","eveningsun.com","examscisco.com","exbulletin.com","expertplay.net","extratorrent.*","extreme-down.*","eztvtorrent.co","f123movies.com","faaduindia.com","fairyanime.com","faitsfizzle.fr","fakazagods.com","fakedetail.com","fanatik.com.tr","fantacalcio.it","fap-nation.org","faperplace.com","faselhdwatch.*","fastdour.store","fatxxxtube.com","faucetdump.com","fduknights.com","fetishburg.com","fettspielen.de","fflivegame.com","fibwatch.store","filemirage.com","fileplanet.com","filesharing.io","filesupload.in","film-adult.com","filme-bune.biz","filmifen.com>>","filmpertutti.*","filmy4waps.org","filmypoints.in","filmyzones.com","filtercams.com","finanztreff.de","finderporn.com","findtranny.com","fine-wings.com","firefaucet.win","fitandwell.com","fitdynamos.com","fleamerica.com","flostreams.xyz","flycutlink.com","fmoonembed.pro","foodgustoso.it","foodtechnos.in","football365.fr","fooxybabes.com","forex-trnd.com","freeforums.net","freehqtube.com","freeltc.online","freemodsapp.in","freepasses.org","freepreset.net","freesoccer.net","freesolana.top","freetubetv.net","freiepresse.de","freshplaza.com","freshremix.net","frostytube.com","fu-4u3omzw0.nl","fucktube4k.com","fuckundies.com","fullporner.com","fullvoyeur.com","gadgetbond.com","gamebanana.com","gameofporn.com","games.amny.com","games.insp.com","games.metro.us","games.metv.com","games.wtop.com","games2rule.com","games4king.com","gamesgames.com","gamesleech.com","gamesradar.com","gayforfans.com","gaypornhot.com","gayxxxtube.net","gazettenet.com","gdr-online.com","gdriveplayer.*","gearjunkie.com","gecmisi.com.tr","genovatoday.it","getintopcm.com","getintoway.com","getmaths.co.uk","getsparkle.net","gettapeads.com","gisvacancy.com","gknutshell.com","gkstreams1.*>>","gkstreams2.*>>","gloryshole.com","gobearcats.com","gofirmware.com","goislander.com","golfdigest.com","golightsgo.com","gomoviesfree.*","goodreturns.in","goodstream.one","googlvideo.com","gorecenter.com","gorgeradio.com","gosbagotui.com","goshockers.com","gostanford.com","gostreamon.net","goterriers.com","gotgayporn.com","gotigersgo.com","gourmandix.com","gousfbulls.com","govtportal.org","grannysex.name","grantorrent1.*","grantorrents.*","graphicget.com","growgritly.com","grubstreet.com","guitarnick.com","gujjukhabar.in","gurbetseli.net","guruofporn.com","gyanitheme.com","gyonlineng.com","haloursynow.pl","hanime1-me.top","hannibalfm.net","hardcorehd.xxx","haryanaalert.*","hausgarten.net","hawtcelebs.com","hdhub4one.pics","hdmovies23.com","hdmoviesfair.*","hdmoviesflix.*","hdmoviesmaza.*","hdpornteen.com","healthelia.com","healthmyst.com","hentai-for.net","hentai-hot.com","hentai-one.com","hentaiasmr.moe","hentaiblue.net","hentaibros.com","hentaicity.com","hentaidays.com","hentaihere.com","hentaipins.com","hentairead.com","hentaisenpai.*","hentaiworld.tv","heraldnews.com","heysigmund.com","hidefninja.com","hilaryhahn.com","hinatasoul.com","hindilinks4u.*","hindimovies.to","hindiporno.pro","hollymoviehd.*","homebooster.de","homeculina.com","horoskop.wp.pl","hortidaily.com","hotcleaner.com","hotgirlhub.com","hotgirlpix.com","houmatoday.com","howtocivil.com","hpaudiobooks.*","huggingface.co","hyogo.ie-t.net","hypershort.com","i123movies.net","iconmonstr.com","idealfollow.in","idlelivelink.*","ilifehacks.com","ilikecomix.com","imagetwist.com","in-cumbria.com","inbbotlist.com","indeonline.com","indi-share.com","indiatimes.com","indopanas.cyou","infocycles.com","infokita17.com","infomaniakos.*","informacion.es","inhumanity.com","insidenova.com","instaporno.net","ios.codevn.net","iqksisgw.xyz>>","isekaitube.com","issstories.xyz","itechfever.com","itopmusics.com","itopmusicx.com","iuhoosiers.com","jacksonsun.com","jacksorrell.tv","jalshamoviez.*","janamathaya.lk","japannihon.com","javaguides.net","javbangers.com","javggvideo.xyz","javhdvideo.org","javheroine.com","javplayers.com","javsexfree.com","javsubindo.com","javtsunami.com","javxxxporn.com","jeniusplay.com","jewelry.com.my","jizzbunker.com","join2babes.com","joyousplay.xyz","jpopsingles.eu","juegoviejo.com","jugomobile.com","justembeds.xyz","justthegays.tv","kaboomtube.com","kahanighar.com","kakarotfoot.ru","kannadamasti.*","kashtanka2.com","keepkoding.com","kendralist.com","kgs-invest.com","kickassanime.*","kickasshydra.*","kiddyshort.com","kindergeld.org","kingofdown.com","kisahdunia.com","kits4beats.com","klartext-ne.de","kokostream.net","komikmanhwa.me","kompasiana.com","kongregate.com","kordramass.com","kurakura21.com","kurakura21.net","kuruma-news.jp","ladkibahin.com","lampungway.com","laprovincia.es","laser-pics.com","latinatoday.it","lauradaydo.com","layardrama21.*","lcsun-news.com","leaderpost.com","leakedzone.com","leakshaven.com","learnospot.com","ledauphine.com","lenconnect.com","lesboluvin.com","lesfoodies.com","letmejerk3.com","lewdcorner.com","lifehacker.com","ligainsider.de","limetorrents.*","linemarlin.com","link.vipurl.in","linkconfig.com","livecamrips.to","livenewsof.com","lizardporn.com","login.asda.com","lokhung888.com","lookmovie186.*","ludwig-van.com","lulustream.com","m.liputan6.com","macheforum.com","mactechnews.de","macworld.co.uk","mad4wheels.com","madchensex.com","madmaxworld.tv","mahitimanch.in","mail.yahoo.com","main-spitze.de","maliekrani.com","manga4life.com","mangamovil.net","manganatos.com","mangaraw18.net","mangaraw4u.com","mangarawad.fit","mangareader.to","mangatrend.org","manhuarmtl.com","manhuascan.com","manhwaclub.net","manhwalist.com","manhwaread.com","marionstar.com","marketbeat.com","masteranime.tv","mathepower.com","maths101.co.za","matureworld.ws","mcafee-com.com","mega-debrid.eu","megacanais.com","megalinks.info","megamovies.org","megapastes.com","mehr-tanken.de","mejortorrent.*","mercato365.com","merkmal-biz.jp","meteologix.com","mewingzone.com","miiiixdrop.net","milanotoday.it","milanworld.net","milffabrik.com","minecraft.buzz","minorpatch.com","mixmods.com.br","mixrootmod.com","mjsbigblog.com","mkv-pastes.com","mobileporn.cam","mockupcity.com","moddedguru.com","modenatoday.it","moegirl.org.cn","mommybunch.com","mommysucks.com","momsextube.pro","monroenews.com","morrowplay.com","mortaltech.com","motchill29.com","motogpstream.*","motorcycle.com","motorgraph.com","motorsport.com","motscroises.fr","movearnpre.com","moviefree2.com","movies2watch.*","moviesapi.club","movieshd.watch","moviesjoy-to.*","moviesjoyhd.to","moviesnation.*","movisubmalay.*","mprogaming.com","mtsproducoes.*","multiplayer.it","mummumtime.com","musicradar.com","musketfire.com","mxpacgroup.com","mycoolmoviez.*","mydesibaba.com","myforecast.com","myglamwish.com","myinstants.com","mylifetime.com","mynewsmedia.co","mypornhere.com","myporntape.com","mysexgamer.com","mysexgames.com","myshrinker.com","mytectutor.com","naasongsfree.*","naijauncut.com","nammakalvi.com","naplesnews.com","naszemiasto.pl","navysports.com","nazarickol.com","nensaysubs.net","neonxcloud.top","neservicee.com","netchimp.co.uk","new.lewd.ninja","newmovierulz.*","news-press.com","newsbreak24.de","newscard24.com","newsherald.com","newsleader.com","ngontinh24.com","nicheporno.com","nichetechy.com","nikaplayer.com","ninernoise.com","nishankhatri.*","niteshyadav.in","nitro-link.com","nitroflare.com","niuhuskies.com","nodenspace.com","nosteam.com.ro","notunmovie.net","notunmovie.org","novaratoday.it","novel-gate.com","novelaplay.com","novelgames.com","novostrong.com","nowosci.com.pl","nudebabes.sexy","nudisteens.com","nulledbear.com","nulledteam.com","nullforums.net","nulljungle.com","nurulislam.org","nylondolls.com","ocregister.com","officedepot.fr","oggitreviso.it","okamimiost.com","omegascans.org","onlineatlas.us","onlinekosh.com","onlineporno.cc","openstartup.tm","opentunnel.net","oregonlive.com","organismes.org","orgasmlist.com","orgyxxxhub.com","orovillemr.com","osubeavers.com","osuskinner.com","ourenseando.es","overhentai.net","packhacker.com","palapanews.com","palofw-lab.com","pandamovies.me","pandamovies.pw","pandanote.info","pantieshub.net","paradepets.com","paste-drop.com","paylaterin.com","peachytube.com","pekintimes.com","pelismartv.com","pelismkvhd.com","pelispedia24.*","pelispoptv.com","pemersatu.link","perfectgirls.*","perfektdamen.*","pervertium.com","perverzija.com","pethelpful.com","petitestef.com","pherotruth.com","phoneswiki.com","picgiraffe.com","pickleball.com","picturelol.com","pimylifeup.com","pink-sluts.net","pinterpoin.com","pirate4all.com","pirateblue.com","pirateblue.net","pirateblue.org","piratemods.com","pivigames.blog","planetsuzy.org","platinmods.com","play-games.com","play.xpass.top","playcast.click","player-cdn.com","player.rtl2.de","player.sbnmp.*","playermeow.com","playertv24.com","playhydrax.com","podkontrola.pl","polsatsport.pl","polskatimes.pl","pop-player.com","porconocer.com","porn0video.com","pornahegao.xyz","pornerbros.com","pornflixhd.com","porngames.club","pornharlot.net","pornincest.net","pornissimo.org","pornktubes.net","pornodavid.com","pornodoido.com","pornofelix.com","pornofisch.com","pornojenny.net","pornoperra.com","pornopics.site","pornoreino.com","pornotommy.com","pornotrack.net","pornozebra.com","pornrabbit.com","pornrewind.com","pornsocket.com","porntrex.video","porntube15.com","pornvideoq.com","portaldoaz.org","portalyaoi.com","powerover.site","powershell.org","premierftp.com","prepostseo.com","primagames.com","primemovies.pl","primevid.click","primevideo.com","printables.com","proapkdown.com","pruefernavi.de","purediablo.com","purepeople.com","pussyspace.com","pussyspace.net","pussystate.com","put-locker.com","putingfilm.com","puzzleship.com","queerdiary.com","querofilmehd.*","questloops.com","rabbitsfun.com","radiopogoda.pl","radiotimes.com","radiotunes.com","rahim-soft.com","ramblinfan.com","rankersadda.in","ravenscans.com","rbxscripts.net","rcostation.xyz","realbbwsex.com","realgfporn.com","realmoasis.com","realsimple.com","record-bee.com","recordbate.com","redecanaishd.*","redecanaistv.*","rednowtube.com","redtubemov.com","reggiotoday.it","reisefrage.net","resortcams.com","revealname.com","reviersport.de","reviewrate.net","richtoscan.com","riminitoday.it","ringelnatz.net","ripplehub.site","rlxtech24h.com","rmacsports.org","roadtrippin.fr","robbreport.com","rokuhentai.com","rollrivers.com","rollstroll.com","romaniasoft.ro","romhustler.org","royaledudes.io","rpmplay.online","rpmstream.live","rubyvidhub.com","rugbystreams.*","ruinmyweek.com","rule34video.co","russland.jetzt","rusteensex.com","ruyashoujo.com","safefileku.com","saita-puls.com","samaysawara.in","sanfoundry.com","saratogian.com","sat.technology","sattaguess.com","savevideo.tube","scoreland.name","scrap-blog.com","screenflash.io","screenrant.com","scriptsomg.com","scriptsrbx.com","scriptzhub.com","section215.com","seeitworks.com","seekplayer.vip","seirsanduk.com","selfhacked.com","serienstream.*","series2watch.*","seriesonline.*","seriesperu.com","seriesyonkis.*","severeporn.com","sex-empire.org","sex-movies.biz","sexcams-24.com","sexgamescc.com","sexgayplus.com","sextubedot.com","sextubefun.com","sextubeset.com","sexvideos.host","sexyaporno.com","sexybabes.club","sexybabesz.com","sexynakeds.com","sgvtribune.com","shahid.mbc.net","shazysport.pro","sheamateur.com","sheeshfans.com","shegotass.info","sheikhmovies.*","shelbystar.com","shemalesin.com","shesfreaky.com","shinobijawi.id","shooshtime.com","shop123.com.tw","short-url.link","shorterall.com","shrinkearn.com","shueisharaw.tv","shupirates.com","siennachat.com","sigarms556.com","siliconera.com","singjupost.com","sitarchive.com","siusalukis.com","skat-karten.de","skrresults.com","slatedroid.com","slickdeals.net","slidesaver.app","slideshare.net","smartinhome.pl","smarttrend.xyz","smiechawatv.pl","snhupenmen.com","solanforum.com","soranews24.com","soundboards.gg","spaziogames.it","speedostream.*","speedzilla.com","speisekarte.de","spiele.bild.de","spieletipps.de","spiritword.net","spoilerplus.tv","sportbikes.net","sporteurope.tv","sportsdark.com","sportsonline.*","sportsurge.net","sproutgigs.com","spy-x-family.*","spyderchat.com","spydertalk.com","srt10forum.com","srt4mation.com","ssrfanatic.com","stadelahly.net","stahnivideo.cz","standard.co.uk","stardewids.com","starzunion.com","stbemuiptv.com","steamverde.net","stireazilei.eu","storiesig.info","storyblack.com","stownrusis.com","straemplay.org","stream2watch.*","streamdesi.com","streamfile.net","streamlord.com","streamruby.com","streamxtv.tech","stripehype.com","studydhaba.com","subtitleone.cc","subtorrents1.*","sulasokvid.icu","super-games.cz","superanimes.in","superhonda.com","svetserialu.io","svetserialu.to","swatchseries.*","swedespeed.com","swordalada.org","tainhanhvn.com","talkceltic.net","talkjarvis.com","tamilnaadi.com","tamilprint29.*","tamilprint30.*","tamilprint31.*","tamilprinthd.*","taradinhos.com","tarnkappe.info","taschenhirn.de","tech-blogs.com","tech-story.net","techcrunch.com","techhelpbd.com","techiestalk.in","techmyntra.net","techperiod.com","techsignin.com","techsslash.com","tecnoaldia.net","tecnobillo.com","tecnoscann.com","tecnoyfoto.com","teenager365.to","teenextrem.com","teenhubxxx.com","teensexass.com","tekkenmods.com","teknoasian.com","telemagazyn.pl","teleshow.wp.pl","telesrbija.com","televiziebi.tv","temp.modpro.co","tennessean.com","tennisactu.net","testserver.pro","textograto.com","textovisia.com","texturecan.com","the-leader.com","the-review.com","theargus.co.uk","theavtimes.com","thefantazy.com","theflixertv.to","thegleaner.com","thehesgoal.com","theinertia.com","themeslide.com","thenetnaija.co","thepiratebay.*","theporngod.com","therichest.com","thesextube.net","thetakeout.com","thethothub.com","thetimes.co.uk","thevideome.com","thotchicks.com","titsintops.com","tojimangas.com","tomshardware.*","topcartoons.tv","topsporter.net","topwebgirls.eu","torinotoday.it","tormalayalam.*","torontosun.com","torrentkong.cc","torrentmac.net","totalsportek.*","tournguide.com","tous-sports.ru","towerofgod.top","toyokeizai.net","tpornstars.com","tradingref.com","trafficnews.jp","trancehost.com","trannyline.com","trashbytes.net","traumporno.com","travelhost.com","treehugger.com","trentonian.com","trentotoday.it","tribunnews.com","tronxminer.com","truckscout24.*","trustpilot.com","tubesafari.com","tubexxxone.com","tukangsapu.net","turbocloud.xyz","turkish123.com","tv-films.co.uk","tv.youtube.com","tvspielfilm.de","twincities.com","ucfknights.com","uciteljica.net","uclabruins.com","ufreegames.com","uiuxsource.com","uktvplay.co.uk","unblocksite.pw","uncpbraves.com","uncwsports.com","unlvrebels.com","uoflsports.com","uploadbank.com","uploadking.net","uploadmall.com","uploadraja.com","upnewsinfo.com","uptostream.com","urlbluemedia.*","urldecoder.org","usctrojans.com","usdtoreros.com","usersdrive.com","utepminers.com","uyduportal.net","v2movies.click","vanityfair.com","vavada5com.com","vbox7-mp3.info","vegamovies4u.*","vegamovvies.to","veo-hentai.com","vestimage.site","video-seed.xyz","video1tube.com","videogamer.com","videolyrics.in","videos1002.com","videoseyred.in","videosgays.net","vidguardto.xyz","vidhidepre.com","vidhidevip.com","vidquickly.com","vidstreams.net","view.ceros.com","viewmature.com","vikistream.com","viralpedia.pro","virustotal.com","vmorecloud.com","voiceloves.com","voipreview.org","voltupload.com","voyeurblog.net","vscode-cdn.net","vulgarmilf.com","vviruslove.com","wantmature.com","warefree01.com","wasmarcade.com","watch-series.*","watchasians.cc","watchomovies.*","watchpornx.com","watchseries1.*","watchseries9.*","wawalove.wp.pl","wcoanimedub.tv","wcoanimesub.tv","wcoforever.net","weihnachten.me","wenxuecity.com","westmanga.info","wetteronline.*","whatfontis.com","whatismyip.com","whats-new.cyou","whatshowto.com","whattomine.com","whodatdish.com","whoisnovel.com","wiacsports.com","wifi4games.com","wigantoday.net","willyweather.*","windbreaker.me","wkutickets.com","wmubroncos.com","womennaked.net","world4ufree1.*","worthcrete.com","wow-mature.com","wowxxxtube.com","wspolczesna.pl","wsucougars.com","www-y2mate.com","www.amazon.com","www.lenovo.com","www.reddit.com","www.tiktok.com","x2download.com","xanimeporn.com","xclusivejams.*","xdld.pages.dev","xerifetech.com","xfrenchies.com","xhofficial.com","xhomealone.com","xhwebsite5.com","xiaomi-miui.gr","xmegadrive.com","xnxxporn.video","xxx-videos.org","xxxbfvideo.net","xxxblowjob.pro","xxxdessert.com","xxxextreme.org","xxxtubedot.com","xxxtubezoo.com","xxxvideohd.net","xxxxselfie.com","xxxymovies.com","xxxyoungtv.com","yabaisub.cloud","yakisurume.com","yelitzonpc.com","yomucomics.com","yottachess.com","youngbelle.net","youporngay.com","youtubetomp3.*","yoututosjeff.*","yuki0918kw.com","yumstories.com","yunakhaber.com","zazzybabes.com","zentralplus.ch","zertalious.xyz","zippyshare.day","zona-leros.com","zonebourse.com","zooredtube.com","0123movie.space","10hitmovies.com","123movies-org.*","123moviesfree.*","123moviesfun.is","18-teen-sex.com","18asiantube.com","18porncomic.com","18teen-tube.com","1direct-cloud.*","1vid1shar.space","3xamatorszex.hu","4allprograms.me","5masterzzz.site","6indianporn.com","abyssplayer.com","adhs-zentrum.de","admediaflex.com","adminreboot.com","adrianoluis.net","adrinolinks.com","advicefunda.com","aeroxplorer.com","agrarwetter.net","ai.hubtoday.app","aitoolsfree.org","alanyapower.com","allclassic.porn","alldeepfake.ink","allotech-dz.com","allpornflix.com","allpussynow.com","alltechnerd.com","allucanheat.com","amazon-love.com","amritadrino.com","anallievent.com","androidapks.biz","androidsite.net","androjungle.com","anime-sanka.com","anime7.download","animedao.com.ru","animenew.com.br","animesultra.net","animexxxsex.com","antenasports.ru","aoashimanga.com","apfelpatient.de","apkmagic.com.ar","app.blubank.com","arabshentai.com","arcadepunks.com","archivebate.com","archiwumalle.pl","argio-logic.net","argusleader.com","arstechnica.com","asia.5ivttv.vip","asiangaysex.net","asianhdplay.net","askcerebrum.com","astrumscans.xyz","atemporal.cloud","atleticalive.it","atresplayer.com","au-di-tions.com","auto-service.de","autoindustry.ro","automat.systems","automothink.com","autoshieldd.com","avoiderrors.com","awdescargas.com","azcardinals.com","babesaround.com","babesinporn.com","babesxworld.com","badgehungry.com","bangpremier.com","baylorbears.com","bdsmkingdom.xyz","bdsmporntub.com","bdsmwaytube.com","beammeup.com.au","bedavahesap.org","beingmelody.com","bellezashot.com","bengalisite.com","bengalxpress.in","bentasker.co.uk","best-shopme.com","best18teens.com","bestialporn.com","bestjavporn.com","beurettekeh.com","bg-gledai.video","bgmateriali.com","bgsufalcons.com","bibliopanda.com","big12sports.com","bigboobs.com.es","bigtitslust.com","bike-magazin.de","bike-urious.com","bikeperfect.com","bintangplus.com","biologianet.com","bizjournals.com","blackpornhq.com","blacksexmix.com","blogpascher.com","blowxxxtube.com","bluebuddies.com","bluedrake42.com","bluemanhoop.com","bluemediafile.*","bluemedialink.*","bluemediaurls.*","bokepsin.in.net","bolly4umovies.*","boobs-mania.com","boobsforfun.com","bookpraiser.com","boxingstream.me","boxingvideo.org","boyfriendtv.com","braziliannr.com","bresciatoday.it","brieffreunde.de","brother-usa.com","buffsports.io>>","buffstreamz.com","buickforums.com","bulbagarden.net","burningseries.*","burytimes.co.uk","buzzheavier.com","caminteresse.fr","camwhoreshd.com","camwhorespy.com","camwhorez.video","captionpost.com","carbonite.co.za","casutalaurei.ro","cataniatoday.it","celticway.co.uk","cempakajaya.com","cerberusapp.com","chatropolis.com","cheatglobal.com","check-imei.info","cheese-cake.net","cheezburger.com","cherrynudes.com","chromeready.com","cieonline.co.uk","cinemablend.com","cinemakottaga.*","cineplus123.org","citibank.com.sg","ciudadgamer.com","claimclicks.com","classicoder.com","classifarms.com","cloudnestra.com","code-source.net","codemystery.com","codeproject.com","coloringpage.eu","comicsporno.xxx","comoinstalar.me","compucalitv.com","computerbild.de","consoleroms.com","convertcase.net","coromon.wiki.gg","cosplaynsfw.xyz","cpomagazine.com","crackthemes.com","crazyashwin.com","crunchyroll.com","cryptoearns.com","cubbiescrib.com","cumshotlist.com","cutiecomics.com","cybertechng.com","cyclingnews.com","cycraracing.com","daemonanime.net","daily-times.com","dailyangels.com","dailybreeze.com","dailycaller.com","dailycamera.com","dailyecho.co.uk","dailyknicks.com","dailymail.co.uk","dailymotion.com","dailypost.co.uk","dailyrecord.com","dailystar.co.uk","dark-gaming.com","dawindycity.com","db-creation.net","dbupatriots.com","dbupatriots.org","decomaniacos.es","definitions.net","delmarvanow.com","desbloqueador.*","descargas2020.*","desirenovel.com","desixxxtube.org","detikbangka.com","detroitnews.com","deutschsex.mobi","devonlife.co.uk","digiztechno.com","diminimalis.com","direct-cloud.me","dirtybadger.com","discoveryplus.*","dlouha-videa.cz","dobleaccion.xyz","docs.google.com","dollarindex.org","domainwheel.com","donnaglamour.it","donnerwetter.de","dopomininfo.com","dota2freaks.com","drake-scans.com","drakerelays.org","drama-online.tv","dramanice.video","dreamcheeky.com","driveplayer.net","droidmirror.com","dtbps3games.com","duplex-full.lol","eaglesnovel.com","easylinkref.com","ebaticalfel.com","echo-news.co.uk","editorsadda.com","edmontonsun.com","edumailfree.com","elektrikmen.com","elpasotimes.com","elperiodico.com","embed.acast.com","embedcanais.com","embedplayer.xyz","embedsports.top","embedstreams.me","emperorscan.com","empire-stream.*","engstreams.shop","enryucomics.com","esportsmonk.com","esportsnext.com","exactpay.online","exam-results.in","explorecams.com","exporntoons.net","extratorrents.*","fabioambrosi.it","fapfapgames.com","farmeramania.de","farminglife.com","faselhd-watch.*","fastcompany.com","faucetbravo.fun","fayobserver.com","fcportables.com","fdlreporter.com","fellowsfilm.com","femdomworld.com","femjoybabes.com","feral-heart.com","fidlarmusic.com","fifetoday.co.uk","file-upload.net","file-upload.org","file.gocmod.com","filecrate.store","filehost9.com>>","filespayout.com","filmesonlinex.*","filmoviplex.com","filmy4wap.co.in","filmyzilla5.com","finalnews24.com","financebolo.com","financemonk.net","financeyogi.net","finanzfrage.net","findnewjobz.com","fingerprint.com","firestream.site","firmenwissen.de","fitnesstipz.com","fizzlefacts.com","fizzlefakten.de","flashsports.org","flordeloto.site","flyanimes.cloud","flygbussarna.se","flywareagle.com","fmradiofree.com","foodandwine.com","footyhunter.lol","forex-yours.com","fourfourtwo.com","foxseotools.com","freebitcoin.win","freebnbcoin.com","freecardano.com","freecricket.net","freegames44.com","freemockups.org","freeomovie.info","freepornjpg.com","freepornsex.net","freethemesy.com","freevpshere.com","freewebcart.com","french-stream.*","ftsefutures.org","fuckedporno.com","fullxxxporn.net","fztvseries.live","g-streaming.com","gadgetspidy.com","gadzetomania.pl","gainesville.com","game.digitap.eu","gamecopyworld.*","gameplayneo.com","gamersglobal.de","games.macon.com","games.word.tips","gamesaktuell.de","gamestorrents.*","gaminginfos.com","gamingvital.com","gartendialog.de","gayboystube.top","gaypornhdfree.*","gaypornlove.net","gaypornwave.com","gayvidsclub.com","gazetaprawna.pl","geiriadur.ac.uk","geissblog.koeln","gendatabase.com","georgiadogs.com","germanvibes.org","gesund-vital.de","getexploits.com","gewinnspiele.tv","gfx-station.com","girlssexxxx.com","givemeaporn.com","givemesport.com","glavmatures.com","globaldjmix.com","go.babylinks.in","gocreighton.com","goexplorers.com","gofetishsex.com","gofile.download","gogoanime.co.in","goislanders.com","gokushiteki.com","golderotica.com","golfchannel.com","golfmonthly.com","gomacsports.com","gomarquette.com","gopsusports.com","gosanangelo.com","goxxxvideos.com","gradehgplus.com","grandmatube.pro","grannyfucko.com","grasshopper.com","grootnovels.com","gsmfirmware.net","gsmfreezone.com","gsmmessages.com","guidetechly.com","guitarworld.com","gut-erklaert.de","hacksnation.com","halohangout.com","handypornos.net","hanimesubth.com","hardcoreluv.com","hardwareluxx.de","harshfaucet.com","hd-analporn.com","hd-easyporn.com","hdjavonline.com","hds-streaming.*","healthfatal.com","heavyfetish.com","heidelberg24.de","helicomicro.com","hentai-moon.com","hentai-senpai.*","hentai2read.com","hentaiarena.com","hentaibatch.com","hentaibooty.com","hentaicloud.com","hentaicovid.org","hentaifreak.org","hentaigames.app","hentaihaven.com","hentaihaven.red","hentaihaven.vip","hentaihaven.xxx","hentaiocean.com","hentaiporno.xxx","hentaipulse.com","heroine-xxx.com","hesgoal-live.io","hiddencamhd.com","hogtiehub.com>>","hokiesports.com","hollymoviehd.cc","hollywoodpq.com","hookupnovel.com","hostserverz.com","hot-cartoon.com","hotgameplus.com","hotmediahub.com","hotpornfile.org","hotsexstory.xyz","hotstunners.com","hotxxxpussy.com","hqxxxmovies.com","hscprojects.com","huntspost.co.uk","iban-rechner.de","ibcomputing.com","ibeconomist.com","ideal-teens.com","idealhome.co.uk","ikramlar.online","ilbassoadige.it","ilgazzettino.it","illicoporno.com","ilmessaggero.it","ilsole24ore.com","imagelovers.com","incgrepacks.com","indiakablog.com","infrafandub.com","inside-handy.de","instabiosai.com","insuredhome.org","interracial.com","inyatrust.co.in","iptvjournal.com","irvinetimes.com","italianoxxx.com","itsonsitetv.com","iwantmature.com","japangaysex.com","japansporno.com","jastrzabpost.pl","javcensored.net","javenglish.cc>>","javindosub.site","javmoviexxx.com","javpornfull.com","javraveclub.com","javteentube.com","javtrailers.com","jaysjournal.com","jetztspielen.de","jnvharidwar.org","jobslampung.net","jokerscores.com","kabarportal.com","karaoketexty.cz","kasvekuvvet.net","katmoviehd4.com","kattannonser.se","kawarthanow.com","keezmovies.surf","kent-life.co.uk","ketoconnect.net","ketubanjiwa.com","kickass-anime.*","kickassanime.ch","kiddyearner.com","kingsleynyc.com","kisshentaiz.com","kitabmarkaz.xyz","kittycatcam.com","kodewebsite.com","komikdewasa.art","komorkomania.pl","krakenfiles.com","kreiszeitung.de","krktcountry.com","kurierverlag.de","kyoto-kanko.net","la123movies.org","langitmovie.com","laptechinfo.com","latinluchas.com","lavozdigital.es","ldoceonline.com","leakgallery.com","lecrabeinfo.net","legionscans.com","lendrive.web.id","lesbiansex.best","levante-emv.com","libertycity.net","librasol.com.br","liga3-online.de","lightsnovel.com","link.3dmili.com","link.asiaon.top","link.cgtips.org","link.codevn.net","linksheild.site","linkvertise.com","live.arynews.tv","livescience.com","livesport24.net","livestreamtv.pk","livexscores.com","livingathome.de","livornotoday.it","lombardiave.com","londonworld.com","lookmoviess.com","looptorrent.org","lotusgamehd.xyz","loudersound.com","lovelynudez.com","lovingsiren.com","luchaonline.com","lucrebem.com.br","lulustream.live","lycee-maroc.com","macombdaily.com","macrotrends.net","magdownload.org","mais.sbt.com.br","maisonbrico.com","mangahentai.xyz","mangahere.today","mangakakalot.gg","mangaonline.fun","mangaraw1001.cc","mangarawjp.asia","manhuarmmtl.com","manhwahentai.me","manoramamax.com","mantrazscan.com","marie-claire.es","marieclaire.com","marimo-info.net","marketmovers.it","maskinbladet.dk","mastakongo.info","mathsstudio.com","mathstutor.life","maxcheaters.com","maxjizztube.com","maxstream.video","maxtubeporn.net","me-encantas.com","medeberiya.site","medeberiya1.com","medeberiyaa.com","mediacast.click","mega4upload.com","mega4upload.net","mejortorrento.*","mejortorrents.*","mejortorrentt.*","memoriadatv.com","mensfitness.com","mensjournal.com","mentalfloss.com","mercerbears.com","mercurynews.com","messinatoday.it","metal-hammer.de","miiiiixdrop.net","milliyet.com.tr","miniminiplus.pl","minutolivre.com","mirrorpoi.my.id","mixrootmods.com","mmsmasala27.com","mobility.com.ng","mockuphunts.com","modelviewer.lol","modporntube.com","moflix-stream.*","molbiotools.com","mommy-pussy.com","momtubeporn.xxx","motherporno.com","mov18plus.cloud","moviemaniak.com","movierulzfree.*","movierulzlink.*","movies2watch.tv","moviescounter.*","moviesonline.fm","moviessources.*","movieuniverse.*","mp3fromyou.tube","mrdeepfakes.com","mscdroidlabs.es","msdos-games.com","msonglyrics.com","msuspartans.com","muchohentai.com","multifaucet.org","musiclutter.xyz","musikexpress.de","myanimelist.net","mybestxtube.com","mydesiboobs.com","myfreeblack.com","mysexybabes.com","mywatchseries.*","myyoungbabe.com","mzansinudes.com","naijanowell.com","naijaray.com.ng","nakedbabes.club","nangiphotos.com","nativesurge.net","nativesurge.top","naughtyza.co.za","nbcolympics.com","needgayporn.com","nekopoicare.*>>","nemzetisport.hu","netflixlife.com","networkhint.com","news-herald.com","news-leader.com","news-on-tour.de","newyorkjets.com","nflspinzone.com","nicexxxtube.com","nissanzclub.com","nizarstream.com","noindexscan.com","noithatmyphu.vn","nokiahacking.pl","northjersey.com","nosteamgames.ro","notebookcheck.*","notesformsc.org","noteshacker.com","notunmovie.link","novelssites.com","nsfwmonster.com","nsfwyoutube.com","nu6i-bg-net.com","nudeslegion.com","nudismteens.com","nullscripts.net","nursexfilme.com","nyaatorrent.com","oceanofmovies.*","okiemrolnika.pl","olympustaff.com","omgexploits.com","online-smss.com","onlinekosten.de","open3dmodel.com","openculture.com","openloading.com","order-order.com","orgasmatrix.com","otokukensaku.jp","otomi-games.com","ourcoincash.xyz","oyundunyasi.net","ozulscansen.com","pacersports.com","pageflutter.com","pakkotoisto.com","palermotoday.it","panda-novel.com","pandamovies.org","pandasnovel.com","paperzonevn.com","paste4free.site","pawastreams.org","pawastreams.pro","pcgameszone.com","pdftoshokan.com","peliculas8k.com","peliculasmx.net","pelisflix20.*>>","pelismarthd.com","pelisxporno.net","pepperlive.info","perezhilton.com","perfektdamen.co","persianhive.com","perugiatoday.it","pewresearch.org","phillyburbs.com","phonerotica.com","pianetalecce.it","pics4upload.com","pimpandhost.com","pinoyalbums.com","pinoyrecipe.net","piratehaven.xyz","pisshamster.com","platinporno.com","play.hbomax.com","player.msmini.*","plugincrack.com","pocket-lint.com","polenjournal.de","popcornstream.*","popdaily.com.tw","porhubvideo.com","porn-monkey.com","pornexpanse.com","pornfactors.com","porngameshd.com","pornhegemon.com","pornhoarder.net","porninblack.com","porno-porno.net","porno-rolik.com","pornohammer.com","pornohirsch.net","pornoklinge.com","pornomanoir.com","pornrusskoe.com","portable4pc.com","premiumporn.org","privatemoviez.*","projectfreetv.*","promimedien.com","proxydocker.com","punishworld.com","pussyhothub.com","qatarstreams.me","quiltfusion.com","quotesshine.com","r1.richtoon.top","rackusreads.com","radio-norge.org","radionatale.com","radionylive.com","radiorockon.com","railwebcams.net","ramdomlives.com","rangerboard.com","ravennatoday.it","readhunters.xyz","redpornblog.com","remodelista.com","rennrad-news.de","renoconcrete.ca","rentbyowner.com","reportera.co.kr","restegourmet.de","retroporn.world","risingapple.com","roaringapps.com","robot-forum.com","rojadirectatv.*","rollingstone.de","romaierioggi.it","romfirmware.com","root-nation.com","route-fifty.com","rule34vault.com","rule34video.com","runnersworld.de","rushuploads.com","ryansharich.com","saabcentral.com","salernotoday.it","samapkstore.com","sampledrive.org","samuraiscan.org","santhoshrcf.com","savanaforum.com","savannahnow.com","savealoonie.com","saxontheweb.net","scan-hentai.net","scatnetwork.com","schwaebische.de","scr950forum.com","sdmoviespoint.*","seadoospark.org","sekaikomik.live","seltosforum.com","serienstream.to","seriesmetro.net","seriouseats.com","serverbd247.com","serviceemmc.com","setfucktube.com","sex-torrent.net","sexanimesex.com","sexoverdose.com","sexseeimage.com","sexwebvideo.com","sexxxanimal.com","sexy-parade.com","sexyerotica.net","seznamzpravy.cz","sfmcompile.club","shadagetech.com","shadowrangers.*","sharegdrive.com","sharinghubs.com","shemalegape.net","shomareh-yab.ir","shopkensaku.com","short-jambo.ink","showcamrips.com","showrovblog.com","siamfishing.com","sieutamphim.org","singingdalong.*","siriusfiles.com","sitetorrent.com","skyroadster.com","slapthesign.com","slateforums.com","sleazyneasy.com","smartcharts.net","smokinvette.com","sms-anonyme.net","sms-receive.net","smsonline.cloud","smumustangs.com","soconsports.com","software-on.com","softwaresde.com","solarchaine.com","sommerporno.com","sondriotoday.it","souq-design.com","sourceforge.net","spanishdict.com","sport890.com.uy","sports-stream.*","sportsonline.si","sportsonline.so","sportsplays.com","sportsseoul.com","sportstiger.com","sportstreamtv.*","ssdhostting.com","starcourier.com","stargazette.com","starstreams.pro","start-to-run.be","staugustine.com","stdrivers.co.uk","sterkinekor.com","stream.bunkr.ru","streamnoads.com","streampass.shop","stripers247.com","stronakobiet.pl","studybullet.com","subtitlecat.com","sueddeutsche.de","sulasokvids.net","sullacollina.it","sumirekeiba.com","superdeporte.es","superembeds.com","supermarches.ca","supraforums.com","surf-magazin.de","svethardware.cz","swift4claim.com","syracusefan.com","tagesspiegel.de","tallahassee.com","tamilultra.team","tapeantiads.com","tapeblocker.com","taycanforum.com","techacrobat.com","techadvisor.com","techastuces.com","techedubyte.com","techinferno.com","technichero.com","technorozen.com","techoreview.com","techprakash.com","techsbucket.com","techyhigher.com","techymedies.com","teen-hd-sex.com","teenpornjpg.com","teensextube.xxx","teenxxxporn.pro","telegraph.co.uk","telepisodes.org","temporeale.info","tenbaiquest.com","tenies-online.*","tennisonline.me","tennisstreams.*","teracourses.com","texassports.com","textreverse.com","thaiairways.com","the-mystery.org","the2seasons.com","theappstore.org","thebarchive.com","thebigblogs.com","theclashify.com","thegrowthop.com","thejetpress.com","themoviesflix.*","thenewsstar.com","theprovince.com","thereporter.com","thespectrum.com","thestreameast.*","theterrace.scot","thetoneking.com","thetowntalk.com","theusaposts.com","theyarehuge.com","thingiverse.com","thisisrussia.io","thueringen24.de","thumpertalk.com","ticketmaster.sg","tickhosting.com","ticonsiglio.com","tieba.baidu.com","timesonline.com","tires.costco.ca","todopolicia.com","toeflgratis.com","tokuzilla.net>>","tokyomotion.com","tokyomotion.net","tophostdeal.com","topnewsshow.com","topperpoint.com","topstarnews.net","torascripts.org","tornadomovies.*","torrentgalaxy.*","torrentstatus.*","torresette.news","tour-magazin.de","tradingview.com","transfermarkt.*","travelnoire.com","trevisotoday.it","triesteprima.it","true-gaming.net","truyenhentaiz.*","truyenqq.com.vn","trytutorial.com","tubegaytube.com","tubepornnow.com","tudongnghia.com","tuktukcinma.com","turbovidhls.com","turkeymenus.com","turystyka.wp.pl","tusachmanga.com","tvanouvelles.ca","tvsportslive.fr","twistedporn.com","twitchnosub.com","tyler-brown.com","u6lyxl0w.skin>>","ukathletics.com","ukaudiomart.com","undeniable.info","underhentai.net","unipanthers.com","updateroj24.com","uploadbeast.com","uploadcloud.pro","uppercutmma.com","usaudiomart.com","user.guancha.cn","vectogravic.com","veekyforums.com","vegamovies3.org","veneziatoday.it","verpelis.gratis","verywellfit.com","vfxdownload.net","vicenzatoday.it","viciante.com.br","vidcloudpng.com","video.genyt.net","videodidixx.com","videosputas.xxx","vidsrc-embed.ru","vik1ngfile.site","ville-ideale.fr","viralharami.com","viralxvideos.es","virtuavixen.com","voyageforum.com","wantedbabes.com","warmteensex.com","watch-my-gf.com","watch.sling.com","watchf1full.com","watchhentai.net","watchmovieshd.*","watchnow7.space","watchporn4k.com","watchpornfree.*","watchserieshd.*","watchtvseries.*","watchxxxfree.pw","wealthcatal.com","weatherzone.com","web.epalovo.com","webmatrices.com","wegotcookies.co","weltfussball.at","wemakesites.net","whattowatch.com","wheelofgold.com","wholenotism.com","wholevideos.com","whowhatwear.com","wieistmeineip.*","wikipooster.com","windowslite.net","windsorstar.com","winnipegsun.com","witcherhour.com","womenshealth.de","wordfinderx.com","world-iptv.club","worldofiptv.com","worldsports.*>>","wowpornlist.xyz","wpgdadatong.com","wristreview.com","wvv-fmovies.com","www.youtube.com","xfuckonline.com","xhardhempus.net","xianzhenyuan.cn","xiaomitools.com","xkeezmovies.com","xmoviesforyou.*","xn--31byd1i.net","xnxxhamster.net","xterraforum.com","xxxindianporn.*","xxxparodyhd.net","xxxpornmilf.com","xxxtubegain.com","xxxtubenote.com","xxxtubepass.com","xxxwebdlxxx.top","yandexcloud.net","yanksgoyard.com","yazilidayim.net","yesmovies123.me","yeutienganh.com","yogablogfit.com","yomoviesnow.com","yorkpress.co.uk","youlikeboys.com","youmedemblik.nl","young-pussy.com","youranshare.com","yourporngod.com","youtubekids.com","yrtourguide.com","ytconverter.app","zeroradio.co.uk","zonavideosx.com","zone-annuaire.*","zoominar.online","007stockchat.com","123movies-free.*","18-teen-porn.com","18-teen-tube.com","18adultgames.com","18comic-gquu.vip","1movielinkbd.com","1movierulzhd.pro","24pornvideos.com","2kspecialist.net","4fingermusic.com","8-ball-magic.com","9now.nine.com.au","aberdeennews.com","about-drinks.com","account.bhvr.com","activevoyeur.com","activistpost.com","actresstoday.com","adblockstrtape.*","adblockstrtech.*","adonisfansub.com","adult-empire.com","adultporn.com.es","advertafrica.net","agedtubeporn.com","aghasolution.com","ajaxshowtime.com","alleveilingen.be","alleveilingen.nl","alliptvlinks.com","allporncomic.com","alphagames4u.com","alphapolis.co.jp","alphasource.site","altselection.com","anakteknik.co.id","analsexstars.com","analxxxvideo.com","androidadult.com","androidfacil.org","androidgreek.com","anime-odcinki.pl","animesexclip.com","animetwixtor.com","animixstream.com","antennasports.ru","antiphishing.biz","aopathletics.org","apkandroidhub.in","app.khaddavi.net","app.simracing.gp","applediagram.com","aquariumgays.com","arezzonotizie.it","articlesmania.me","ashleyhardat.com","asianimage.co.uk","asianmassage.xyz","asianpornjav.com","assettoworld.com","asyaanimeleri.pw","athlonsports.com","atlantisscan.com","auburntigers.com","audiofanzine.com","audycje.tokfm.pl","augustacrime.com","autosettings.win","autotrader.co.uk","avellinotoday.it","azby.fmworld.net","baby-vornamen.de","backyardboss.net","bangyourwife.com","barrheadnews.com","barrier-free.net","base64decode.org","bcuathletics.com","beaddiagrams.com","beritabangka.com","berlin-teltow.de","bestblackgay.com","bestcash2020.com","bestgamehack.top","bestgrannies.com","besthdmovies.com","bestpornflix.com","bestsextoons.com","beta.plus.rtl.de","biblegateway.com","bigbuttshub2.top","bikeportland.org","birdswatcher.com","bisceglielive.it","bitchesgirls.com","blackandteal.com","blog.livedoor.jp","blowjobfucks.com","bloxinformer.com","bloxyscripts.com","bluemediafiles.*","bluerabbitrx.com","blueridgenow.com","bmw-scooters.com","boardingarea.com","boerse-online.de","bollywoodfilma.*","bondagevalley.cc","book.trivago.com","boolwowgirls.com","boote-magazin.de","bootstrample.com","bostonherald.com","boysxclusive.com","brandbrief.co.kr","bravoerotica.com","bravoerotica.net","breatheheavy.com","breedingmoms.com","bristolworld.com","buffalobills.com","buffalowdown.com","businesstrend.jp","butlersports.com","butterpolish.com","bysedikamoum.com","bysesayeveum.com","caesarjaco.co.id","call2friends.com","cambstimes.co.uk","caminspector.net","campusfrance.org","camvideoshub.com","camwhoresbay.com","caneswarning.com","capecodtimes.com","cartoonporno.xxx","ccnworldtech.com","celtadigital.com","championdrive.co","charexempire.com","chattanoogan.com","cheatography.com","chelsea24news.pl","chicagobears.com","chieflyoffer.com","choiceofmods.com","chubbyelders.com","cizzyscripts.com","claimsatoshi.xyz","clever-tanken.de","clickndownload.*","clipconverter.cc","cloudgallery.net","cmumavericks.com","coin-profits.xyz","collegehdsex.com","colliersnews.com","coloredmanga.com","comeletspray.com","cometogliere.com","comicspornow.com","comicsvalley.com","computerpedia.in","convert2mp3.club","convertinmp4.com","courierpress.com","courseleader.net","cr7-soccer.store","cracksports.me>>","creativebloq.com","criptologico.com","cryptoclicks.net","cryptofaucet.xyz","cryptojunkie.net","cryptomonitor.in","culturequizz.com","cybercityhelp.in","cyberstumble.com","cydiasources.net","dailyboulder.com","dailypudding.com","dailytips247.com","dailyuploads.net","dakotaforums.com","darknessporn.com","darkwanderer.net","dasgelbeblatt.de","dataunlocker.com","dattebayo-br.com","davewigstone.com","dayoftheweek.org","daytonflyers.com","ddl-francais.com","deepfakeporn.net","deepswapnude.com","demonicscans.org","derbyworld.co.uk","derryjournal.com","designparty.sx>>","desikamababa.com","detroitlions.com","devaccellabs.com","diariodeibiza.es","dirtytubemix.com","discoveryplus.in","divicast.watch>>","doanhnghiepvn.vn","dobrapogoda24.pl","dobreprogramy.pl","donghuaworld.com","dorsetecho.co.uk","downloadbatch.me","downloadsite.org","downloadsoft.net","dpscomputing.com","dryscalpgone.com","dualshockers.com","dudleynews.co.uk","duplichecker.com","dvdgayonline.com","earncrypto.co.in","eartheclipse.com","eastbaytimes.com","easymilftube.net","ebook-hunter.org","ecom.wixapps.net","edufileshare.com","einfachschoen.me","eleceedmanhwa.me","eletronicabr.com","elevationmap.net","eliobenedetto.it","embedseek.online","empire-anime.com","emulatorsite.com","english101.co.za","eslauthority.com","esportstales.com","everysextube.com","ewrc-results.com","exclusivomen.com","explorersweb.com","fallbrook247.com","familyporner.com","famousnipple.com","fastdownload.top","faucetcrypto.com","faucetcrypto.net","favefreeporn.com","favoyeurtube.net","femmeactuelle.fr","fernsehserien.de","fetishshrine.com","filecatchers.com","filespayouts.com","filmestorrent.tv","filmyhitlink.xyz","financacerta.com","financeehelp.com","financeguidz.com","finofilipino.org","fitnessholic.net","flatpanelshd.com","floridatoday.com","footwearnews.com","foreverquote.xyz","forexcracked.com","forextrader.site","forgepattern.net","forum-xiaomi.com","foxsports.com.au","freegetcoins.com","freehardcore.com","freehdvideos.xxx","freemcserver.net","freemomstube.com","freemoviesu4.com","freeporncave.com","freevstplugins.*","freshersgold.com","fullxxxmovies.me","fumettologica.it","fussballdaten.de","gadgetxplore.com","gadsdentimes.com","game-repack.site","gamemodsbase.com","gamers-haven.org","games.boston.com","games.kansas.com","games.modbee.com","games.puzzles.ca","games.sacbee.com","games.sltrib.com","games.usnews.com","gamesrepacks.com","gamingbeasts.com","gamingdeputy.com","gaminglariat.com","ganstamovies.com","gartenlexikon.de","gaydelicious.com","gazetalubuska.pl","gbmwolverine.com","gdrivelatino.net","gdrivemovies.xyz","gemiadamlari.org","genialetricks.de","gentlewasher.com","getdatgadget.com","getdogecoins.com","getfreegames.net","gezegenforum.com","ghostsfreaks.com","gidplayer.online","gigemgazette.com","girlschannel.net","glasgowworld.com","go.discovery.com","go.gociwidey.com","go.shortnest.com","goblackbears.com","godstoryinfo.com","goetbutigers.com","gogetadoslinks.*","gomcpanthers.com","gometrostate.com","gophersports.com","gopornindian.com","greenarrowtv.com","gruene-zitate.de","gtamaxprofit.com","guitarplayer.com","gutesexfilme.com","hadakanonude.com","handelsblatt.com","happyinshape.com","hard-tubesex.com","hardfacefuck.com","harpersbazaar.fr","hausbau-forum.de","hayatarehber.com","hd-tube-porn.com","healthylifez.com","hechosfizzle.com","heilpraxisnet.de","helpdeskgeek.com","hemeltoday.co.uk","hentaicomics.pro","hentaiseason.com","hentaistream.com","hentaivideos.net","hometalkpaid.com","hotcopper.com.au","hotdreamsxxx.com","houstonpress.com","hqpornstream.com","huskercorner.com","id.condenast.com","idmextension.xyz","ignoustudhelp.in","ikindlebooks.com","imagereviser.com","imageshimage.com","imagetotext.info","imperiofilmes.co","infinityfree.com","inprogrammer.com","intelligencer.ca","intellischool.id","interviewgig.com","investopedia.com","investorveda.com","isekaibrasil.com","isekaipalace.com","jacksonville.com","jalshamoviezhd.*","japaneseasmr.com","japanesefuck.com","japanfuck.com.es","javenspanish.com","javfullmovie.com","journalduweb.org","justblogbaby.com","justswallows.net","kakarotfoot.ru>>","katiescucina.com","kawaii-anime.com","kayifamilytv.com","khatrimazafull.*","kingdomfiles.com","kingstreamz.site","kireicosplay.com","kitchennovel.com","kitraskimisi.com","knowyourmeme.com","kodibeginner.com","kokosovoulje.com","komikstation.com","komputerswiat.pl","kshowsubindo.org","kstatesports.com","ksuathletics.com","kurakura21.space","kuttymovies1.com","lakeshowlife.com","lampungkerja.com","larvelfaucet.com","lascelebrite.com","latesthdmovies.*","latinohentai.com","lavanguardia.com","lawyercontact.us","leaderlive.co.uk","lectormangaa.com","leechpremium.net","lehighsports.com","lesbiantube.club","letmewatchthis.*","lettersolver.com","levelupalone.com","lg-firmwares.com","libramemoria.com","lifesurance.info","lightxxxtube.com","limetorrents.lol","linkneverdie.net","linux-magazin.de","linuxexplain.com","live.vodafone.de","livenewsflix.com","lk21official.*>>","logofootball.net","london-now.co.uk","lookmovie.studio","loudountimes.com","ltpcalculator.in","luminatedata.com","lumpiastudio.com","lustaufsleben.at","lutontoday.co.uk","macrocreator.com","magicseaweed.com","mahobeachcam.com","mammaebambini.it","manga-scantrad.*","mangacanblog.com","mangaforfree.com","mangaindo.web.id","mangakuri.online","masstamilans.com","mastaklomods.com","masterplayer.xyz","matshortener.xyz","mature-tube.sexy","maxisciences.com","meconomynews.com","mee-cccdoz45.com","meetdownload.com","megafilmeshd20.*","mejortorrents1.*","merlinshoujo.com","meteoetradar.com","meteoradar.co.uk","metin2alerts.com","milanreports.com","milfxxxpussy.com","milkporntube.com","misterdonghua.in","mlookalporno.com","mockupgratis.com","mockupplanet.com","moto-station.com","mountaineast.org","movielinkhub.xyz","movierulz2free.*","movierulzwatch.*","movieshdwatch.to","movieshubweb.com","moviesnipipay.me","moviesrulzfree.*","moviestowatch.tv","mrproblogger.com","msmorristown.com","msumavericks.com","musiker-board.de","my-ford-focus.de","myair.resmed.com","mycivillinks.com","mydownloadtube.*","myfitnesspal.com","mylivestream.pro","mymotherlode.com","mypapercraft.net","myradioonline.pl","namethatporn.com","naruldonghua.com","nationalpost.com","nativesurge.info","nauathletics.com","naughtyblogs.xyz","neatfreeporn.com","neatpornodot.com","netflixporno.net","netizensbuzz.com","newsinlevels.com","newsletter.co.uk","newsobserver.com","newstvonline.com","nghetruyenma.net","nguyenvanbao.com","nhentaihaven.org","niftyfutures.org","nikkansports.com","nintendolife.com","nl.hardware.info","nontonhentai.net","norfolkmag.co.uk","notebookchat.com","notiziemusica.it","novablogitalia.*","nude-teen-18.com","nudemomshots.com","null-scripts.net","nwfdailynews.com","officecoach24.de","older-mature.net","onestringlab.com","onlineathens.com","onlineporn24.com","onlyfanvideo.com","onlygangbang.com","onlygayvideo.com","onlyindianporn.*","open.spotify.com","openloadmovies.*","optimizepics.com","oranhightech.com","orenoraresne.com","oswegolakers.com","otakuanimess.net","outlook.live.com","overtakefans.com","oxfordmail.co.uk","ozbargain.com.au","pagalworld.video","pandaatlanta.com","pandafreegames.*","paradoxscans.com","parentcircle.com","parking-map.info","pdfstandards.net","pedroinnecco.com","penis-bilder.com","personefamose.it","petoskeynews.com","phinphanatic.com","physics101.co.za","pigeonburger.xyz","pilotsglobal.com","pinsexygirls.com","play.history.com","playarcady.com>>","player.gayfor.us","player.hdgay.net","player.pop.co.uk","player4me.online","playsexgames.xxx","pleasuregirl.net","plumperstube.com","plumpxxxtube.com","poconorecord.com","pokeca-chart.com","police.community","ponselharian.com","porn-hd-tube.com","pornclassic.tube","pornclipshub.com","pornforrelax.com","porngayclips.com","pornobengala.com","pornoborshch.com","pornoteensex.com","pornsex-pics.com","pornstargold.com","pornuploaded.net","pornvideotop.com","pornwatchers.com","pornxxxplace.com","pornxxxxtube.net","portnywebcam.com","portsmouth.co.uk","post-gazette.com","postcrescent.com","postermockup.com","powerover.site>>","practicequiz.com","prajwaldesai.com","printedwaste.com","privacy-mgmt.com","privatenudes.com","programme-tv.net","programsolve.com","prosiebenmaxx.de","purduesports.com","purposegames.com","puzzles.nola.com","pythonjobshq.com","qrcodemonkey.net","rabbitstream.net","radio-danmark.dk","radio-deejay.com","reaclassical.com","realityblurb.com","realjapansex.com","receptyonline.cz","recordonline.com","redbirdrants.com","rendimentibtp.it","repack-games.com","reportbangla.com","reporternews.com","ribbelmonster.de","rimworldbase.com","ringsidenews.com","ripplestream4u.*","rivianforums.com","rocketrevise.com","rollingstone.com","royale-games.com","rule34hentai.net","rv-ecommerce.com","s1000rrforum.com","sabishiidesu.com","safehomefarm.com","sainsburys.co.uk","saradahentai.com","sarugbymag.co.za","satoshifaucet.io","savethevideo.com","savingadvice.com","schaken-mods.com","schildempire.com","schoolcheats.net","scioniaforum.com","scionimforum.com","scoutevforum.com","scripts.edi.wang","search.brave.com","seat-forum.co.uk","seattletimes.com","secretsdujeu.com","segwayforums.com","semuanyabola.com","sensualgirls.org","serial1forum.com","serienjunkies.de","seriesflixhd.*>>","serieslandia.com","sesso-escort.com","sexfilmkiste.com","sexflashgame.org","sexhardtubes.com","sexlargetube.com","sexmomvideos.com","sexontheboat.xyz","sexpornasian.com","sextingforum.net","sexybabesart.com","sharelink-1.site","sheepesports.com","shelovesporn.com","shemalemovies.us","shemalepower.xyz","shemalestube.com","shercoforums.com","shoot-yalla.live","short.croclix.me","shotgunworld.com","showbizbites.com","shrinkforearn.in","shrinklinker.com","signupgenius.com","sikkenscolore.it","simpleflying.com","simplyvoyage.com","sites.google.com","sitesunblocked.*","skidrowcodex.net","skidrowcrack.com","skincaretalk.com","skintagsgone.com","smallseotools.ai","smart-wohnen.net","smartermuver.com","smartevforum.com","smashyplayer.top","sniperforums.com","soccershoes.blog","softdevelopp.com","softwaresite.net","solution-hub.com","sonataforums.com","soonersports.com","soundpark-club.*","southpark.cc.com","soyoungteens.com","specialstage.com","spigotunlocked.*","splinternews.com","sportpiacenza.it","sports.yahoo.com","sportsloverz.xyz","sportstream.live","spotifylists.com","ss.randomkzn.com","sshconect.com.br","sssinstagram.com","stablerarena.com","stagatvfiles.com","stalowemiasto.pl","starlinktalk.com","stelvioforum.com","stiflersmoms.com","stileproject.com","stillcurtain.com","stockhideout.com","stopstreamtv.net","storieswatch.com","stream.nflbox.me","stream4free.live","streamblasters.*","streamcenter.xyz","streamextreme.cc","streamingnow.mov","streamingworld.*","strefabiznesu.pl","stromerforum.com","stromtrooper.com","strtapeadblock.*","suamusica.com.br","suffolkmag.co.uk","sukidesuost.info","sunshine-live.de","supremebabes.com","sussexlife.co.uk","swiftuploads.com","sxmislandcam.com","synoniemboek.com","tamarindoyam.com","tapelovesads.org","taroot-rangi.com","tatsumi-crew.net","teachmemicro.com","techgeek.digital","techkhulasha.com","techlearning.com","technewslive.org","tecnotutoshd.net","teensexvideos.me","telegratuita.com","tempatwisata.pro","text-compare.com","the1security.com","thecozyapron.com","thecustomrom.com","thefappening.pro","thegadgetking.in","thehiddenbay.com","theinventory.com","thelandryhat.com","thelosmovies.com","thelovenerds.com","thematurexxx.com","thenational.scot","thenerdstash.com","thenewsdrill.com","thenextplanet1.*","theorie-musik.de","thepiratebay.org","thepoorcoder.com","thesportster.com","thesportsupa.com","thestarpress.com","thesundevils.com","thetrendverse.in","thevikingage.com","thisisfutbol.com","timesnownews.com","timesofindia.com","timminspress.com","tipsenweetjes.nl","tires.costco.com","tiroalpaloes.net","titansonline.com","tnstudycorner.in","todoandroid.live","tomshardware.com","tonanmedia.my.id","topvideosgay.com","toramemoblog.com","torrentkitty.one","totallyfuzzy.net","totalsportek.app","toureiffel.paris","towsontigers.com","tptvencore.co.uk","tradersunion.com","travelerdoor.com","trendytalker.com","trucosonline.com","truetrophies.com","tube-teen-18.com","tube.shegods.com","tuotromedico.com","turbogvideos.com","turboplayers.xyz","turtleviplay.xyz","tutorialsaya.com","tvtechnology.com","tweakcentral.net","twobluescans.com","typinggames.zone","uconnhuskies.com","unfriend-app.com","unionpayintl.com","uniquestream.net","universegunz.net","unrealengine.com","upfiles-urls.com","upgradedhome.com","upstyledaily.com","urlgalleries.net","ustrendynews.com","uvmathletics.com","uwlathletics.com","vancouversun.com","vandaaginside.nl","vegamoviese.blog","veryfreeporn.com","verywellmind.com","vichitrainfo.com","videocdnal24.xyz","videosection.com","vikingf1le.us.to","vinstartheme.com","viralvideotube.*","viralxxxporn.com","vivrebordeaux.fr","voiranime.stream","voyeur-house.org","voyeurfrance.net","voyeurxxxsex.com","vrporngalaxy.com","vvdailypress.com","watchanime.video","watchfreekav.com","watchfreexxx.net","watchmovierulz.*","watchmovies2.com","wbschemenews.com","wearevoice.co.uk","web.facebook.com","webcamsdolls.com","webcheats.com.br","webdesigndev.com","webdeyazilim.com","webseriessex.com","websitesball.com","werkzeug-news.de","whentostream.com","whitexxxtube.com","wiadomosci.wp.pl","wildpictures.net","willow.arlen.icu","windowsonarm.org","wolfgame-ar.site","womanandhome.com","woodmagazine.com","word-grabber.com","worldhistory.org","worldjournal.com","wrestlinginc.com","wrzesnia.info.pl","wunderground.com","wvuathletics.com","www.amazon.co.jp","www.amazon.co.uk","www.facebook.com","wysokieobcasy.pl","xhamster-art.com","xhamsterporno.mx","xvideos-full.com","xxxretrofuck.com","xxxteenyporn.com","xxxvideos247.com","yellowbridge.com","yesjavplease.fun","youtubetoany.com","youtubetowav.net","youwatch.monster","ysokuhou.blog.jp","zdravenportal.eu","zecchino-doro.it","ziggogratis.site","ziminvestors.com","ziontutorial.com","zippyshare.cloud","zwergenstadt.com","123moviesonline.*","123strippoker.com","12thmanrising.com","1337x.unblocked.*","1337x.unblockit.*","19-days-manga.com","1movierulzhd.hair","1teentubeporn.com","3addedminutes.com","acapellas4u.co.uk","acdriftingpro.com","adblockplustape.*","adffdafdsafds.sbs","adrenaline.com.br","alaskananooks.com","allcelebspics.com","alternativeto.net","altyazitube22.lat","amateur-twink.com","amateurfapper.com","ancient-origins.*","andhrafriends.com","androidonepro.com","androidpolice.com","animalwebcams.net","anime-torrent.com","animecenterbr.com","animeidhentai.com","animelatinohd.com","animeonline.ninja","animesonlinecc.us","anonymousemail.me","apostoliclive.com","arabcanadanews.ca","arabshentai.com>>","arcade.lemonde.fr","armypowerinfo.com","assignmentdon.com","asyaanimeleri.top","atalantini.online","autoexpress.co.uk","ayradvertiser.com","babyjimaditya.com","badassoftcore.com","badgerofhonor.com","bafoeg-aktuell.de","bandyforbundet.no","bargainbriana.com","beaconjournal.com","beargoggleson.com","bebasbokep.online","beritasulteng.com","besthdgayporn.com","besthugecocks.com","beyondtheflag.com","bgmiupdate.com.in","bigdickwishes.com","bigtitsxxxsex.com","black-matures.com","blackhatworld.com","blizzboygames.net","blog.linksfire.co","blog.textpage.xyz","blogcreativos.com","blogtruyenmoi.com","bollywoodchamp.in","bostoncommons.net","bracontece.com.br","bradleybraves.com","brazzersbabes.com","brindisireport.it","brokensilenze.net","browncrossing.net","brushednickel.biz","bryantenunder.com","bucksherald.co.uk","burymercury.co.uk","calgaryherald.com","camchickscaps.com","cameronaggies.com","catatanonline.com","cdn.gledaitv.live","celebritablog.com","charbelnemnom.com","chat.tchatche.com","cheat.hax4you.net","cheboygannews.com","checkfiletype.com","chicksonright.com","cinema-sketch.com","citethisforme.com","citizen-times.com","citpekalongan.com","ciudadblogger.com","clarionledger.com","classicreload.com","clickjogos.com.br","coatingsworld.com","codingshiksha.com","coempregos.com.br","compota-soft.work","computercrack.com","computerfrage.net","computerhilfen.de","comunidadgzone.es","conferenceusa.com","consoletarget.com","cool-style.com.tw","coolmath4kids.com","coolmathgames.com","costcoinsider.com","countrylife.co.uk","countypress.co.uk","countytimes.co.uk","cracked-games.org","crichd-player.top","cruisingearth.com","cryptednews.space","cryptowidgets.net","crystalcomics.com","cumbrialife.co.uk","curiosidadtop.com","cyclingweekly.com","daemon-hentai.com","dailyamerican.com","dailybulletin.com","dailydemocrat.com","dailyfreebits.com","dailygeekshow.com","dailytech-news.eu","dallascowboys.com","damndelicious.net","darts-scoring.com","dawnofthedawg.com","dealsfinders.blog","dearcreatives.com","deine-tierwelt.de","deinesexfilme.com","dejongeturken.com","denverbroncos.com","descarga-animex.*","design4months.com","designtagebuch.de","desitelugusex.com","developer.arm.com","diamondfansub.com","diaridegirona.cat","diariocordoba.com","diencobacninh.com","dirtbikerider.com","dirtyindianporn.*","dissmercury.co.uk","doctor-groups.com","dodi-repacks.site","dorohedoro.online","downloadtanku.org","downloadudemy.com","downloadwella.com","duellinksmeta.com","dynastyseries.com","dzienniklodzki.pl","e-hausaufgaben.de","ealingtimes.co.uk","easyjapanesee.com","easyvidplayer.com","ebonyassclips.com","editions-actu.org","einfachtitten.com","elamigosgames.net","elamigosgamez.com","elamigosgamez.net","elystandard.co.uk","empire-streamz.fr","emulatorgames.net","encurtandourl.com","engel-horoskop.de","enormousbabes.net","entertubeporn.com","epsilonakdemy.com","eromanga-show.com","estrepublicain.fr","eternalmangas.org","etownbluejays.com","euro2024direct.ru","eurotruck2.com.br","extreme-board.com","extremotvplay.com","faceittracker.net","fansonlinehub.com","fantasticporn.net","fastconverter.net","fatgirlskinny.net","fattubevideos.net","femalefirst.co.uk","fgcuathletics.com","fightinghawks.com","file.magiclen.org","fileditchfiles.me","financefernly.com","financialpost.com","finanzas-vida.com","fineretroporn.com","finexxxvideos.com","firstinspires.org","fitnakedgirls.com","flight-report.com","floridagators.com","foodtalkdaily.com","footballstream.tv","footfetishvid.com","footstockings.com","fordownloader.com","formatlibrary.com","forum.blu-ray.com","fplstatistics.com","free-wargamer.com","freeboytwinks.com","freecodezilla.net","freecourseweb.com","freemagazines.top","freeoseocheck.com","freepdf-books.com","freepornstream.cc","freepornvideo.sex","freepornxxxhd.com","freerealvideo.com","freethesaurus.com","freex2line.online","freexxxvideos.pro","freshstuff4u.info","friendproject.net","frkn64modding.com","frosinonetoday.it","fuerzasarmadas.eu","fuldaerzeitung.de","fullxxxmovies.net","futbolsayfasi.net","games-manuals.com","games.puzzler.com","games.thestar.com","gamesofdesire.com","gaminggorilla.com","gastongazette.com","gaypornhdfree.com","gebrauchtwagen.at","getwallpapers.com","gewinde-normen.de","girlsofdesire.org","girlswallowed.com","gobigtitsporn.com","goblueraiders.com","godriveplayer.com","gogueducation.com","goltelevision.com","googleapis.com.de","googleapis.com.do","gothunderbirds.ca","gowatchseries.net","grannyfuckxxx.com","grannyxxxtube.net","graphicgoogle.com","grsprotection.com","hakunamatata5.org","hallo-muenchen.de","happy-otalife.com","hardcoregamer.com","hardwaretimes.com","harrowtimes.co.uk","hbculifestyle.com","hdvintagetube.com","headlinerpost.com","healbot.dpm15.net","healthcheckup.com","hegreartnudes.com","help.cashctrl.com","hentaibrasil.info","hentaienglish.com","hentaitube.online","heraldtribune.com","herefordtimes.com","hideandseek.world","hikarinoakari.com","hollywoodlife.com","hostingunlock.com","hotkitchenbag.com","hotspringsofbc.ca","houseandgarden.co","houstontexans.com","howtoconcepts.com","hunterscomics.com","hyperosthemes.org","iedprivatedqu.com","igniteseurope.com","imgdawgknuttz.com","imperialstudy.com","independent.co.uk","indianporn365.net","indojavstream.com","infinitybuilds.gg","infinityscans.net","infinityscans.org","infinityscans.xyz","inside-digital.de","insidermonkey.com","instantcloud.site","insurancepost.xyz","integraforums.com","ipswichstar.co.uk","ironwinter6m.shop","isekaisubs.web.id","ithacajournal.com","jamesbornmain.com","janammusic.in.net","japaneseholes.com","jardiner-malin.fr","jeechallenger.com","jokersportshd.org","juegos.elpais.com","k-statesports.com","k-statesports.net","k-statesports.org","kandisvarlden.com","kenshi.fandom.com","kh-pokemon-mc.com","khabardinbhar.net","kickasstorrents.*","kill-the-hero.com","kimcilonlyofc.com","kiuruvesilehti.fi","know-how-tree.com","kontenterabox.com","kontrolkalemi.com","koreanbeauty.club","korogashi-san.org","kreis-anzeiger.de","kurierlubelski.pl","lachainemeteo.com","lacuevadeguns.com","laksa19.github.io","lavozdegalicia.es","lebois-racing.com","lecanalauditif.ca","lectormangass.net","lecturisiarome.ro","leechpremium.link","leechyscripts.net","libertestreamvf.*","limerickleader.ie","limontorrents.com","line-stickers.com","link.snipcash.com","link.turkdown.com","linuxsecurity.com","liverpoolworld.uk","lovegrowswild.com","lubbockonline.com","lucagrassetti.com","luciferdonghua.in","luckypatchers.com","lycoathletics.com","macanevowners.com","malaysiastock.biz","mangakakalove.com","maps4study.com.br","marieclaire.co.uk","marthastewart.com","mature-chicks.com","mdzsmutpcvykb.net","media.cms.nova.cz","meltontimes.co.uk","metaforespress.gr","mfmfinancials.com","miamidolphins.com","miaminewtimes.com","milfpussy-sex.com","minecraftwild.com","mizugigurabia.com","mlbpark.donga.com","mlbstreaming.live","mobilanyheter.net","modelsxxxtube.com","modescanlator.net","mommyporntube.com","moonblinkwifi.com","motorradfrage.net","motorradonline.de","moviediskhd.cloud","movielinkbd4u.com","moviezaddiction.*","mundovideoshd.com","murtonroofing.com","music.youtube.com","muyinteresante.es","myabandonware.com","myair2.resmed.com","myfunkytravel.com","mzansixporn.co.za","nasdaqfutures.org","national-park.com","nationalworld.com","negative.tboys.ro","nepalieducate.com","networklovers.com","new-xxxvideos.com","newryreporter.com","newsandstar.co.uk","newsshopper.co.uk","nextchessmove.com","ngin-mobility.com","nieuwsvandedag.nl","nightlifeporn.com","nikkeifutures.org","njwildlifecam.com","nobodycancool.com","nonsensediamond.*","northeast.aaa.com","nzpocketguide.com","oceanof-games.com","oceanoffgames.com","officedepot.co.cr","officialpanda.com","olemisssports.com","ondemandkorea.com","onepiecepower.com","onlinemschool.com","onlineteenhub.com","ontariofarmer.com","openspeedtest.com","opensubtitles.com","oportaln10.com.br","osmanonline.co.uk","osthessen-news.de","ottawacitizen.com","outdoorchannel.de","overwatchporn.xxx","palmbeachpost.com","pandaznetwork.com","panel.skynode.pro","pantyhosepink.com","paramountplus.com","paraveronline.org","patriotledger.com","paypalobjects.com","pghk.blogspot.com","phimlongtieng.net","phonefirmware.com","pistonpowered.com","play.aidungeon.io","playembedapi.site","player.glomex.com","player.kinoton.cc","playerflixapi.com","playerjavseen.com","playmyopinion.com","playporngames.com","playstreaming.win","pleated-jeans.com","pockettactics.com","popcornmovies.org","porngirlstube.com","pornoenspanish.es","pornoschlange.com","pornxxxvideos.net","practicalkida.com","prague-blog.co.il","premiumporn.org>>","prensaesports.com","prescottenews.com","press-citizen.com","pressconnects.com","presstelegram.com","progameguides.com","project-free-tv.*","projectfreetv.one","promisingapps.com","promo-visits.site","protege-liens.com","publicananker.com","publicdomainq.net","publicdomainr.net","publicflashing.me","punisoku.blogo.jp","pussytorrents.org","qatarstreams.me>>","queenofmature.com","radiolovelive.com","radiosymphony.com","ragnarokmanga.com","rancheroforum.com","randomarchive.com","rateyourmusic.com","readallcomics.com","readcomiconline.*","readfireforce.com","realvoyeursex.com","redesigndaily.com","registerguard.com","reloadedsteam.com","reporterpb.com.br","reprezentacija.rs","retrosexfilms.com","reviewjournal.com","rhyljournal.co.uk","richieashbeck.com","robloxscripts.com","rojadirectatvhd.*","roms-download.com","rule34.paheal.net","samfordsports.com","sanangelolive.com","sanmiguellive.com","santafeforums.com","sarkarinaukry.com","sayphotobooth.com","scandichotels.com","schoolsweek.co.uk","scirocconet.co.uk","scontianastro.com","screenfetch4.cyou","searchnsucceed.in","seasons-dlove.net","seatroutforum.com","send-anywhere.com","series9movies.com","sexmadeathome.com","sexyfreepussy.com","shahiid-anime.net","shanelocaldog.com","shentai-anime.com","shinshi-manga.net","shittokuadult.net","shootersforum.com","shootingworld.com","shortencash.click","shotgunforums.com","shrink-service.it","sidearmsocial.com","sideplusleaks.com","sierraevforum.com","sim-kichi.monster","simply-hentai.com","simplyrecipes.com","simplywhisked.com","simulatormods.com","skidrow-games.com","skillheadlines.in","skodacommunity.de","skylineowners.com","slaughtergays.com","smallseotools.com","soccerworldcup.me","softwaresblue.com","solsticeforum.com","solterraforum.com","sotemnovinhas.com","south-park-tv.biz","spectrum.ieee.org","speculationis.com","sponsorhunter.com","sportanalytic.com","sportlerfrage.net","sportsgames.today","sportzonline.site","stapadblockuser.*","steam-repacks.net","stellarthread.com","stepsisterfuck.me","stingerforums.com","storefront.com.ng","stories.los40.com","straatosphere.com","streamadblocker.*","streaming-one.com","streamingunity.to","streamlivetv.site","streamonsport99.*","streamshunters.eu","stringreveals.com","suanoticia.online","subaruoutback.org","subaruxvforum.com","super-ethanol.com","superflixapi.best","superherohype.com","surreycomet.co.uk","surreyworld.co.uk","suzuki-forums.com","suzuki-forums.net","suzukicentral.com","tabele-kalorii.pl","taifood-blog.asia","tamaratattles.com","tamilbrahmins.com","tamilsexstory.net","tattoosbeauty.com","tautasdziesmas.lv","techadvisor.co.uk","techlog.ta-yan.ai","technewsrooms.com","technewsworld.com","techsolveprac.com","teenpornvideo.sex","teenpornvideo.xxx","testlanguages.com","texture-packs.com","thaihotmodels.com","the-gazette.co.uk","theadvertiser.com","theandroidpro.com","thecelticblog.com","thecubexguide.com","thedailybeast.com","thedigitalfix.com","thefreebieguy.com","thegamearcade.com","thehealthsite.com","theismailiusa.org","thekingavatar.com","theliveupdate.com","theouterhaven.net","theregister.co.uk","theresident.co.uk","thermoprzepisy.pl","thesprucepets.com","thousandbabes.com","tichyseinblick.de","tiktokcounter.net","times-gazette.com","timesnowhindi.com","timesreporter.com","timestelegram.com","tippsundtricks.co","titfuckvideos.com","tmail.sys64738.at","tomatespodres.com","toplickevesti.com","toptenreviews.com","torrent-pirat.com","torrentdownload.*","trannylibrary.com","trannyxxxtube.net","truyen-hentai.com","truyenaudiocv.net","tubepornasian.com","ultimate-catch.eu","ultrateenporn.com","umatechnology.org","undeadwalking.com","unsere-helden.com","uptechnologys.com","urjalansanomat.fi","url.gem-flash.com","utepathletics.com","vanillatweaks.net","venusarchives.com","vide-greniers.org","video.gazzetta.it","videogameszone.de","videos.remilf.com","vietnamanswer.com","viralitytoday.com","virtualnights.com","visualnewshub.com","vitalitygames.com","voiceofdenton.com","voyeurpornsex.com","voyeurspyporn.com","voyeurxxxfree.com","walesfarmer.co.uk","wannafreeporn.com","watchanimesub.net","watchfacebook.com","watchsouthpark.tv","websiteglowgh.com","weknowconquer.com","welcometojapan.jp","wirralglobe.co.uk","wirtualnemedia.pl","wohnmobilforum.de","worldfreeware.com","worldgreynews.com","worthitorwoke.com","wpsimplehacks.com","xfreepornsite.com","xhamsterdeutsch.*","xnxx-sexfilme.com","xxxonlinefree.com","yesdownloader.com","zeenews.india.com","zeijakunahiko.com","zeroto60times.com","zippysharecue.com","1001tracklists.com","101soundboards.com","123moviesready.org","123moviestoday.net","247footballnow.com","7daystodiemods.com","adblockeronstape.*","addictinggames.com","adultasianporn.com","advertisertape.com","afasiaarchzine.com","airportwebcams.net","akuebresources.com","allureamateurs.net","alternativa104.net","amateur-mature.net","androidcentral.com","angrybirdsnest.com","animesonliner4.com","anothergraphic.org","antenasport.online","arcade.buzzrtv.com","arcadeprehacks.com","arkadiumhosted.com","arsiv.mackolik.com","asian-teen-sex.com","asianbabestube.com","asianpornfilms.com","asiansexdiarys.com","asianstubefuck.com","atlantafalcons.com","atlasstudiousa.com","autocadcommand.com","badasshardcore.com","baixedetudo.net.br","ballexclusives.com","barstoolsports.com","basic-tutorials.de","bdsmslavemovie.com","beamng.wesupply.cx","bearchasingart.com","bedfordtoday.co.uk","beermoneyforum.com","beginningmanga.com","berliner-kurier.de","beruhmtemedien.com","best-xxxvideos.com","bettingexchange.it","bidouillesikea.com","bigdata-social.com","bigdata.rawlazy.si","bigpiecreative.com","bigsouthsports.com","bigtitsxxxfree.com","birdsandblooms.com","birminghamworld.uk","blisseyhusband.net","blogredmachine.com","blogx.almontsf.com","blowjobamateur.net","blowjobpornset.com","bluecoreinside.com","bluemediastorage.*","bombshellbling.com","bonsaiprolink.shop","bosoxinjection.com","bridportnews.co.uk","burnleyexpress.net","businessinsider.de","calculatorsoup.com","camwhorescloud.com","captown.capcom.com","cararegistrasi.com","caseyseemavoid.com","casos-aislados.com","cayenneevforum.com","cdimg.blog.2nt.com","cerbahealthcare.it","cheshirelife.co.uk","chiangraitimes.com","chicagobearshq.com","chicagobullshq.com","chicasdesnudas.xxx","chikianimation.org","cintateknologi.com","clampschoolholic.*","classicalradio.com","classicxmovies.com","climaaovivo.com.br","clothing-mania.com","codingnepalweb.com","comeumamao.monster","comicspornoxxx.com","comparteunclic.com","consejosytrucos.co","consentmanager.net","contractpharma.com","cornwalllife.co.uk","cotswoldlife.co.uk","couponscorpion.com","cr7-soccer.store>>","cravenherald.co.uk","crimsonscrolls.net","crm.urlwebsite.com","cronachedibirra.it","cronachesalerno.it","dallasobserver.com","datapendidikan.com","dawgpounddaily.com","delawareonline.com","denverpioneers.com","derehamtimes.co.uk","descargaspcpro.net","desifuckonline.com","deutschekanale.com","devicediary.online","dianaavoidthey.com","diariodenavarra.es","digicol.dpm.org.cn","dirtyasiantube.com","dirtygangbangs.com","discover-sharm.com","diyphotography.net","diyprojectslab.com","donghuanosekai.com","doublemindtech.com","downloadcursos.top","downloadgames.info","downloadmusic.info","downloadpirate.com","dragonball-zxk.com","dramathical.stream","dulichkhanhhoa.net","e-mountainbike.com","elconfidencial.com","elearning-cpge.com","embed-player.space","embed.croconet.cam","empire-streaming.*","english-dubbed.com","ent.f-frontier.com","enterprisenews.com","ericeastweight.com","essexlifemag.co.uk","eugenemakedraw.com","evdeingilizcem.com","eveningtimes.co.uk","eveningtribune.com","exactlyhowlong.com","expressandstar.com","expressbydgoski.pl","familyhandyman.com","favoyeurtube.net>>","fightingillini.com","financialjuice.com","fireflix.pages.dev","flacdownloader.com","flashgirlgames.com","flashingjungle.com","foodiesgallery.com","foreversparkly.com","forum.cstalking.tv","francaisfacile.net","free-gay-clips.com","freeadultcomix.com","freeadultvideos.cc","freebiesmockup.com","freecoursesite.com","freefireupdate.com","freegogpcgames.com","freemockupzone.com","freemoviesfull.com","freepublicporn.com","freereceivesms.com","freeviewmovies.com","freevipservers.net","freevstplugins.net","freewoodworking.ca","freex2line.onlinex","friscofighters.com","fritidsmarkedet.dk","fuckhairygirls.com","fuckingsession.com","fullvideosporn.com","gamerevolution.com","games.arkadium.com","games.kentucky.com","games.mashable.com","games.thestate.com","gamingforecast.com","gaypornmasters.com","gazetakrakowska.pl","gazette-news.co.uk","gdrivelatinohd.net","geniale-tricks.com","geniussolutions.co","girlsgogames.co.uk","glasgowtimes.co.uk","go.bucketforms.com","goafricaonline.com","gobankingrates.com","gocurrycracker.com","godrakebulldog.com","gorro-4go5b3nj.fun","greeksubsmovies.me","grouppornotube.com","gruenderlexikon.de","gudangfirmwere.com","guessthemovie.name","guessthephrase.xyz","guiafinanceiro.top","hamptonpirates.com","hard-tube-porn.com","healthfirstweb.com","healthnewsreel.com","healthy4pepole.com","heatherdisarro.com","hentaipornpics.net","hentaisexfilms.com","heraldscotland.com","heraldseries.co.uk","hibsobserver.co.uk","highkeyfinance.com","hindustantimes.com","homeairquality.org","homebuilding.co.uk","homemoviestube.com","hotbabeswanted.com","hotxxxjapanese.com","hqamateurtubes.com","https-xhamster.com","huffingtonpost.com","huitranslation.com","humanbenchmark.com","hyundaitucson.info","idedroidsafelink.*","idevicecentral.com","ifreemagazines.com","ilcamminodiluce.it","imagetranslator.io","indecentvideos.com","indesignskills.com","indianbestporn.com","indianpornvideos.*","indiansexbazar.com","infinitehentai.com","infinityblogger.in","infojabarloker.com","informatudo.com.br","informaxonline.com","insidemarketing.it","insidememorial.com","insider-gaming.com","intercelestial.com","investor-verlag.de","iowaconference.com","italianporn.com.es","ithinkilikeyou.net","iusedtobeaboss.com","jacksonguitars.com","japanesemomsex.com","jeepreconforum.com","jemontremabite.com","jeux.meteocity.com","johnfullwonder.com","jojolandsmanga.com","joomlabeginner.com","jujustu-kaisen.com","juliewomanwish.com","justfamilyporn.com","justpicsplease.com","kawaguchimaeda.com","keighleynews.co.uk","kellywhatcould.com","keralatelecom.info","kickasstorrents2.*","kilburntimes.co.uk","knowyourphrase.com","kobitacocktail.com","komisanwamanga.com","kr-weathernews.com","krebs-horoskop.com","kstatefootball.net","kstatefootball.org","laopinioncoruna.es","leagueofgraphs.com","leckerschmecker.me","legiongamesgod.com","leighjournal.co.uk","leo-horoscopes.com","letribunaldunet.fr","leviathanmanga.com","levismodding.co.uk","lib.hatenablog.com","lincolncourier.com","link.get2short.com","link.paid4link.com","linkedmoviehub.top","linux-community.de","literarysomnia.com","littlebigsnake.com","liveandletsfly.com","localemagazine.com","longbeachstate.com","loyolaramblers.com","luzernerzeitung.ch","lyricsongation.com","m.timesofindia.com","magazyn-kuchnia.pl","maggotdrowning.com","magicgameworld.com","maketecheasier.com","makotoichikawa.net","mallorcazeitung.es","manager-magazin.de","manchesterworld.uk","mangas-origines.fr","manoramaonline.com","maraudersports.com","mathplayground.com","maturetubehere.com","maturexxxclips.com","mcdonoughvoice.com","mctechsolutions.in","mediascelebres.com","megafilmeshd50.com","megapornfreehd.com","mein-wahres-ich.de","melaterevancha.com","merlininkazani.com","mespornogratis.com","mesquitaonline.com","miltonkeynes.co.uk","minecraftskins.com","minhasdelicias.com","mobilelegends.shop","mobiletvshows.site","modele-facture.com","moflix-stream.fans","montereyherald.com","motorcyclenews.com","moviescounnter.com","moviesonlinefree.*","mygardening411.com","myhentaicomics.com","myneobuxportal.com","mypornstarbook.net","nadidetarifler.com","naijachoice.com.ng","nakedgirlsroom.com","nakedneighbour.com","nauci-engleski.com","nauci-njemacki.com","netaffiliation.com","neueroeffnung.info","nevadawolfpack.com","newarkadvocate.com","newcastleworld.com","news-geinou100.com","newyorkupstate.com","niestatystyczny.pl","nightdreambabe.com","nlab.itmedia.co.jp","nontonvidoy.online","noodlemagazine.com","nudebeachpussy.com","nudecelebforum.com","nuevos-mu.ucoz.com","nyharborwebcam.com","oceanbreezenyc.org","officegamespot.com","omnicalculator.com","onemileatatime.com","onepunch-manga.com","onetimethrough.com","onlineradiobox.com","onlinesudoku.games","onlinetutorium.com","onlinework4all.com","onscreensvideo.com","openchat-review.me","pakistaniporn2.com","passeportsante.net","passportaction.com","pc-spiele-wiese.de","pcgameshardware.de","peachprintable.com","peliculas-dvdrip.*","penarthtimes.co.uk","penisbuyutucum.net","pestleanalysis.com","pinayviralsexx.com","plainasianporn.com","play.starsites.fun","player.euroxxx.net","player.vidplus.pro","playeriframe.lol>>","playretrogames.com","pliroforiki-edu.gr","policesecurity.com","policiesreview.com","polskawliczbach.pl","pornhubdeutsch.net","pornmaturetube.com","pornohubonline.com","pornovideos-hd.com","pornvideospass.com","powerthesaurus.org","premiumstream.live","present.rssing.com","printablecrush.com","problogbooster.com","productkeysite.com","progress-index.com","projectfreetv2.com","projuktirkotha.com","proverbmeaning.com","psicotestuned.info","pussytubeebony.com","racedepartment.com","radio-en-direct.fr","radio-hrvatska.com","radioitalylive.com","radionorthpole.com","ratemyteachers.com","realfreelancer.com","realtormontreal.ca","recherche-ebook.fr","record-courier.com","redamateurtube.com","redstormsports.com","replica-watch.info","reporter-times.com","reporterherald.com","resultadostris.com","rightdark-scan.com","rincondelsazon.com","ripcityproject.com","risefromrubble.com","royston-crow.co.uk","sabornutritivo.com","samurai.rzword.xyz","sankakucomplex.com","scarletandgame.com","scarletknights.com","schoener-wohnen.de","sciencechannel.com","scopateitaliane.it","scramblerforum.com","seacoastonline.com","seamanmemories.com","selfstudybrain.com","sexiestpicture.com","sexteenxxxtube.com","sexy-youtubers.com","sexykittenporn.com","sexymilfsearch.com","shadowrangers.live","sheboyganpress.com","shieldsgazette.com","shipseducation.com","shipsnostalgia.com","shrivardhantech.in","shropshirestar.com","shutupandgo.travel","sidelionreport.com","sidexsideworld.com","siirtolayhaber.com","simpledownload.net","siteunblocked.info","skyscrapercity.com","slingshotforum.com","slowianietworza.pl","smithsonianmag.com","snowplowforums.com","sooeveningnews.com","sosyalbilgiler.net","southernliving.com","southparkstudios.*","spank-and-bang.com","spoiledmaltese.com","sportbikeworld.com","sports-arena.space","sportstohfa.online","stapewithadblock.*","starbikeforums.com","starnewsonline.com","stevesnovasite.com","sthelensstar.co.uk","stingrayforums.com","stirlingnews.co.uk","stormtrakforum.com","stream.nflbox.me>>","streamelements.com","streaming-french.*","strtapeadblocker.*","sturgisjournal.com","subarubrzforum.com","subaruforester.org","sunderlandecho.com","surgicaltechie.com","sweeteroticart.com","syracusecrunch.com","tapeadsenjoyer.com","tauntongazette.com","tcpermaculture.com","technicalviral.com","telefullenvivo.com","telexplorer.com.ar","theblissempire.com","thecalifornian.com","thecelticbhoys.com","theendlessmeal.com","thefirearmblog.com","thegardnernews.com","thegoldendaily.com","thehentaiworld.com","thelesbianporn.com","thepewterplank.com","thepiratebay10.org","theralphretort.com","thestarphoenix.com","thesuperdownload.*","thetimesherald.com","thiagorossi.com.br","thisisourbliss.com","tiervermittlung.de","tiktokrealtime.com","times-series.co.uk","times-standard.com","timesandstar.co.uk","tiny-sparklies.com","tips-and-tricks.co","tonpornodujour.com","topbiography.co.in","torrentdosfilmes.*","torrentdownloads.*","totalsportekhd.com","traductionjeux.com","trannysexmpegs.com","transgirlslive.com","traveldesearch.com","trendyol-milla.com","tribeathletics.com","trovapromozioni.it","truckingboards.com","truyenbanquyen.com","truyenhentai18.net","tuhentaionline.com","tulsahurricane.com","turboimagehost.com","tuscaloosanews.com","tv3play.skaties.lv","tvonlinesports.com","tweaksforgeeks.com","txstatebobcats.com","ucirvinesports.com","ukrainesmodels.com","uncensoredleak.com","universfreebox.com","unlimitedfiles.xyz","urbanmilwaukee.com","urlaubspartner.net","venus-and-mars.com","vermangasporno.com","verywellhealth.com","victor-mochere.com","videos.porndig.com","videosinlevels.com","videosxxxputas.com","vintagepornfun.com","vintagepornnew.com","vintagesexpass.com","waitrosecellar.com","watch.shout-tv.com","watchadsontape.com","wblaxmibhandar.com","weatherzone.com.au","web.livecricket.is","webloadedmovie.com","websitesbridge.com","werra-rundschau.de","wheatbellyblog.com","windowscentral.com","windowsmatters.com","winteriscoming.net","wohnungsboerse.net","woman.excite.co.jp","worldofpcgames.com","worldstreams.click","wormser-zeitung.de","www.cloudflare.com","www.primevideo.com","xbox360torrent.com","xda-developers.com","xn--kckzb2722b.com","xpressarticles.com","xxx-asian-tube.com","xxxanimemovies.com","yify-subtitles.org","youwatch-serie.com","yt-downloaderz.com","ytmp4converter.com","zxi.mytechroad.com","aachener-zeitung.de","abukabir.fawrye.com","abyssplay.pages.dev","academiadelmotor.es","adblockstreamtape.*","addtobucketlist.com","adultgamesworld.com","agrigentonotizie.it","aliendictionary.com","allafricangirls.net","allindiaroundup.com","alloaadvertiser.com","allporncartoons.com","almohtarif-tech.net","altadefinizione01.*","amateur-couples.com","amaturehomeporn.com","amazingtrannies.com","androidrepublic.org","angeloyeo.github.io","animesonlineshd.com","annoncesescorts.com","anonymous-links.com","anonymousceviri.com","app.link2unlock.com","app.studysmarter.de","aprenderquechua.com","arabianbusiness.com","ardrossanherald.com","arizonawildcats.com","arnaqueinternet.com","arrowheadaddict.com","artificialnudes.com","asiananimaltube.org","asianporntube69.com","audiobooks4soul.com","audiotruyenfull.com","bailbondsfinder.com","baltimoreravens.com","beautypackaging.com","beisbolinvernal.com","berliner-zeitung.de","bestmaturewomen.com","bigcockfreetube.com","bigsouthnetwork.com","blackenterprise.com","blog.cloudflare.com","bluemediadownload.*","bordertelegraph.com","bracknellnews.co.uk","brentwoodlive.co.uk","businessinsider.com","calculascendant.com","cambrevenements.com","canuckaudiomart.com","celebritynakeds.com","celebsnudeworld.com","certificateland.com","championpeoples.com","chawomenshockey.com","chicagosportshq.com","chubbypornmpegs.com","citationmachine.net","civilenggforall.com","classicpornbest.com","classicpornvids.com","clevelandbrowns.com","clydebankpost.co.uk","collegeteentube.com","columbiacougars.com","columbiatribune.com","comicsxxxgratis.com","commande.rhinov.pro","commsbusiness.co.uk","comofuncionaque.com","compilationtube.xyz","comprovendolibri.it","concealednation.org","consigliatodanoi.it","couponsuniverse.com","courier-journal.com","coworkingczerska.pl","crackedsoftware.biz","creativebusybee.com","crossdresserhub.com","crosswordsolver.com","crystal-launcher.pl","custommapposter.com","daddyfuckmovies.com","dailycommercial.com","dailyjobposting.xyz","dailymaverick.co.za","dartmouthsports.com","der-betze-brennt.de","descargatepelis.com","deseneledublate.com","desktopsolution.org","detroitjockcity.com","dev.fingerprint.com","developerinsider.co","diariodemallorca.es","diarioeducacion.com","dichvureviewmap.com","diendancauduong.com","digitalfernsehen.de","digitalstudiome.com","divinelifestyle.com","divxfilmeonline.net","dktechnicalmate.com","download.megaup.net","dubipc.blogspot.com","dynamicminister.net","dziennikbaltycki.pl","dziennikpolski24.pl","dziennikzachodni.pl","edmontonjournal.com","elamigosedition.com","ellibrepensador.com","embed.tmp-url.pro>>","en-thunderscans.com","erotic-beauties.com","eveningnews24.co.uk","eventiavversinews.*","expresskaszubski.pl","fakenhamtimes.co.uk","falkirkherald.co.uk","fansubseries.com.br","fatblackmatures.com","faucetcaptcha.co.in","felicetommasino.com","fifaultimateteam.it","filmeonline2018.net","filmesonlinehd1.org","firstasianpussy.com","footballfancast.com","footballtransfer.ru","fortnitetracker.com","fplstatistics.co.uk","franceprefecture.fr","free-trannyporn.com","freecoursesites.com","freecoursesonline.*","freegamescasual.com","freeindianporn.mobi","freeindianporn2.com","freeplayervideo.com","freesexvideos24.com","freetarotonline.com","frustfrei-lernen.de","fuckmonstercock.com","fuckslutsonline.com","futura-sciences.com","gagaltotal666.my.id","gallant-matures.com","gamecocksonline.com","games.bradenton.com","games.dailymail.com","games.fresnobee.com","games.heraldsun.com","games.sunherald.com","gazetawroclawska.pl","gazetteherald.co.uk","gazetteseries.co.uk","generacionretro.net","geo.dailymotion.com","gesund-vital.online","gfilex.blogspot.com","global.novelpia.com","gloswielkopolski.pl","goarmywestpoint.com","godrakebulldogs.com","godrakebulldogs.net","goodnewsnetwork.org","hailfloridahail.com","halesowennews.co.uk","hardcorelesbian.xyz","hardwarezone.com.sg","hardwoodhoudini.com","hartvannederland.nl","haus-garten-test.de","haveyaseenjapan.com","hawaiiathletics.com","hayamimi-gunpla.com","healthbeautybee.com","helpnetsecurity.com","hentai-mega-mix.com","hentaianimezone.com","hentaisexuality.com","heraldmailmedia.com","hieunguyenphoto.com","highdefdiscnews.com","hindimatrashabd.com","hindimearticles.net","hindimoviesonline.*","historicaerials.com","hmc-id.blogspot.com","hollandsentinel.com","home-xxx-videos.com","homesandgardens.com","horseshoeheroes.com","hotbeautyhealth.com","hqhardcoreporno.com","ianrequireadult.com","ilbolerodiravel.org","ilkleygazette.co.uk","independentmail.com","indianpornvideo.org","individualogist.com","ingyenszexvideok.hu","insidertracking.com","insidetheiggles.com","interculturalita.it","iptvxtreamcodes.com","itsecuritynews.info","iulive.blogspot.com","jacquieetmichel.net","japanesexxxporn.com","jessicaclearout.com","joguinhosgratis.com","journalstandard.com","justcastingporn.com","justsexpictures.com","k-statefootball.net","k-statefootball.org","kentstatesports.com","kingjamesgospel.com","kingsofkauffman.com","kissmaturestube.com","klettern-magazin.de","kreuzwortraetsel.de","kstateathletics.com","ladypopularblog.com","lawweekcolorado.com","learnchannel-tv.com","legionpeliculas.org","legionprogramas.org","leitesculinaria.com","lemino.docomo.ne.jp","letrasgratis.com.ar","limiteddollqjc.shop","lindalastattack.com","livetv.moviebite.cc","livingstondaily.com","localizaagencia.com","lufkindailynews.com","m.economictimes.com","m.jobinmeghalaya.in","marketrevolution.eu","masashi-blog418.com","maturepornphoto.com","measuringflower.com","mediatn.cms.nova.cz","meeting.tencent.com","meicho.marcsimz.com","miamiairportcam.com","miamibeachradio.com","midweekherald.co.uk","migliori-escort.com","mikaylaarealike.com","mindmotion93y8.shop","minecraftraffle.com","minhaconexao.com.br","minutemirror.com.pk","mittelbayerische.de","mobilesexgamesx.com","montrealgazette.com","morinaga-office.net","motherandbaby.co.uk","movies-watch.com.pk","multicanaistt.space","mycentraljersey.com","myhentaigallery.com","mynaturalfamily.com","myreadingmanga.info","norwichbulletin.com","noticiascripto.site","nottinghamworld.com","novelsparadise.site","nurparatodos.com.ar","octavestreaming.com","oldgrannylovers.com","onlinefetishporn.cc","opencrude.github.io","opisanie-kartin.com","orangespotlight.com","outdoor-magazin.com","painting-planet.com","parasportontario.ca","parrocchiapalata.it","pcgamebenchmark.com","peopleenespanol.com","petitegirlsnude.com","pharmaguideline.com","phoenixnewtimes.com","phonereviewinfo.com","pickleballclubs.com","picspornamateur.com","planetminecraft.com","platform.autods.com","play.dictionary.com","play.geforcenow.com","play.mylifetime.com","play.playkrx18.site","player.popfun.co.uk","player.uwatchfree.*","pompanobeachcam.com","poradyiwskazowki.pl","pornjapanesesex.com","pornocolegialas.org","pornocolombiano.net","pornosubtitula2.com","pornstarsadvice.com","portmiamiwebcam.com","porttampawebcam.com","pranarevitalize.com","procyclingstats.com","protege-torrent.com","psychology-spot.com","quest.to-travel.net","raccontivietati.com","radio-australia.org","radio-osterreich.at","radiosantaclaus.com","radiotormentamx.com","rangersreview.co.uk","redowlanalytics.com","relampagomovies.com","reneweconomy.com.au","richmondspiders.com","ripplestream4u.shop","rojadirectaenhd.net","rojadirectatvlive.*","romanticlesbian.com","rundschau-online.de","rysafe.blogspot.com","samurai.wordoco.com","santacruzforums.com","santoinferninho.com","savingsomegreen.com","scansatlanticos.com","scholarshiplist.org","schrauben-normen.de","secondhandsongs.com","sempredirebanzai.it","sempreupdate.com.br","serieshdpormega.com","seriezloaded.com.ng","setsuyakutoushi.com","sex-free-movies.com","shogaisha-shuro.com","shogaisha-techo.com","shreveporttimes.com","silveradosierra.com","sixsistersstuff.com","skidrowreloaded.com","slingshotforums.com","smartkhabrinews.com","snowblowerforum.com","snowmobileforum.com","snowmobileworld.com","soap2day-online.com","soccerfullmatch.com","soccerworldcup.me>>","sociologicamente.it","somerset-life.co.uk","somulhergostosa.com","sourcingjournal.com","sousou-no-frieren.*","southcoasttoday.com","spa.center.ivof.com","sportitalialive.com","sportowefakty.wp.pl","sportzonline.site>>","spotidownloader.com","ssdownloader.online","standardmedia.co.ke","stealthoptional.com","stormininnorman.com","storynavigation.com","stoutbluedevils.com","stream.offidocs.com","stream.pkayprek.com","streamadblockplus.*","streamcasthub.store","streamshunters.eu>>","streamtapeadblock.*","summarynetworks.com","supermotojunkie.com","susanexpectcare.com","sussexexpress.co.uk","suzukiatvforums.com","svetatnazdraveto.bg","sweetadult-tube.com","tainio-mania.online","tamilfreemp3songs.*","tapewithadblock.org","teachersupdates.net","technicalline.store","tekniikanmaailma.fi","telecharger-igli4.*","thebalancemoney.com","theberserkmanga.com","theboltonnews.co.uk","thecrazytourist.com","thedailyjournal.com","theglobeandmail.com","themehospital.co.uk","themepluginblog.com","thenorthwestern.com","theoaklandpress.com","therecordherald.com","thesaltysoldier.com","thesimsresource.com","thesmokingcuban.com","thetorquereport.com","thewatchseries.live","throwsmallstone.com","timesnowmarathi.com","timesrecordnews.com","timmaybealready.com","tiz-cycling-live.io","tophentaicomics.com","toptenknowledge.com","totalfuckmovies.com","transexuales.gratis","trendsderzukunft.de","trucs-et-astuces.co","tubepornclassic.com","tubevintageporn.com","turkishseriestv.net","turtleboysports.com","tutorialsduniya.com","tw-hkt.blogspot.com","uktvplay.uktv.co.uk","ultimate-guitar.com","urbandictionary.com","usinger-anzeiger.de","utahstateaggies.com","valleyofthesuns.com","vickisaveworker.com","vinylcollective.com","vip.stream101.space","virtualdinerbot.com","vitadacelebrita.com","wallpaperaccess.com","watch-movies.com.pk","watchlostonline.net","watchmonkonline.com","watchmoviesrulz.com","watchonlinemovie.pk","wearesunderland.com","webhostingoffer.org","weneverbeenfree.com","weristdeinfreund.de","windows-7-forum.net","winit.heatworld.com","wintools.poziel.dev","witneygazette.co.uk","woffordterriers.com","worcesternews.co.uk","worldstarhiphop.com","worldtravelling.com","www2.tmyinsight.net","xhamsterdeutsch.xyz","xn--nbkw38mlu2a.com","xnxx-downloader.net","xnxx-sex-videos.com","xxxhentaimovies.com","yaoimangaonline.com","yellowblissroad.com","yeovilexpress.co.uk","yorkshirelife.co.uk","yorkshirepost.co.uk","your-daily-girl.com","youramateurporn.com","youramateurtube.com","yourlifeupdated.net","youtubedownloader.*","zeeplayer.pages.dev","25yearslatersite.com","2adultflashgames.com","acienciasgalilei.com","adult-sex-gamess.com","adultdvdparadise.com","akatsuki-no-yona.com","allcelebritywiki.com","allcivilstandard.com","allnewindianporn.com","aman-dn.blogspot.com","amateurebonypics.com","amateuryoungpics.com","analysis-chess.io.vn","androidapkmodpro.com","androidauthority.com","androidtunado.com.br","angolopsicologia.com","animalextremesex.com","apenasmaisumyaoi.com","aquiyahorajuegos.net","aroundthefoghorn.com","aspdotnet-suresh.com","augustachronicle.com","ayobelajarbareng.com","ayrshire-today.co.uk","badassdownloader.com","bailiwickexpress.com","banglachotigolpo.xyz","bestmp3converter.com","bestshemaleclips.com","bigtitsporn-tube.com","birmingham-now.co.uk","blackwoodacademy.org","bloggingawaydebt.com","bloggingguidance.com","boainformacao.com.br","bogowieslowianscy.pl","bollywoodshaadis.com","boxofficebusiness.in","br.nacaodamusica.com","broncosportforum.com","browardpalmbeach.com","bucksfreepress.co.uk","bustyshemaleporn.com","cachevalleydaily.com","canberratimes.com.au","captcha-delivery.com","cartoonstvonline.com","cartoonvideos247.com","centralboyssp.com.br","centralfifetimes.com","charlestoughrace.com","chasingthedonkey.com","climbingtalshill.com","commercialappeal.com","consiglietrucchi.com","coolmath4parents.com","crackstreamshd.click","creators.nafezly.com","cumnockchronicle.com","dailygrindonline.net","dairylandexpress.com","davidsonbuilders.com","decorativemodels.com","deliciousmagazine.pl","demonyslowianskie.pl","derbyshirelife.co.uk","derricknationtop.com","descargaseriestv.com","diglink.blogspot.com","divxfilmeonline.tv>>","djsofchhattisgarh.in","docs.fingerprint.com","donna-cerca-uomo.com","dorsetmagazine.co.uk","downloadfilm.website","dunfermlinepress.com","durhamopenhouses.com","ear-phone-review.com","edivaldobrito.com.br","educationbluesky.com","embed.hideiframe.com","escort-in-italia.com","essen-und-trinken.de","eurostreaming.casino","eveshamjournal.co.uk","exmouthjournal.co.uk","extremereportbot.com","fairforexbrokers.com","falmouthpacket.co.uk","famosas-desnudas.org","fastpeoplesearch.com","filmeserialegratis.*","filmpornofrancais.fr","finanznachrichten.de","finding-camellia.com","fitbook-magazine.com","fle-5r8dchma-moo.com","football-ukraine.com","foreverconscious.com","forexwikitrading.com","forge.plebmasters.de","forum.lolesporte.com","forum.thresholdx.net","fotbolltransfers.com","fr.streamon-sport.ru","free-sms-receive.com","freebigboobsporn.com","freelistenonline.com","freemagazinespdf.com","freemedicalbooks.org","freepatternsarea.com","freereadnovel.online","freeromsdownload.com","freestreams-live.*>>","freethailottery.live","freshshemaleporn.com","fullywatchonline.com","funeral-memorial.com","gaget.hatenablog.com","games.abqjournal.com","games.dallasnews.com","games.denverpost.com","games.kansascity.com","games.sixtyandme.com","games.wordgenius.com","gardeningknowhow.com","gearingcommander.com","gesundheitsfrage.net","getfreesmsnumber.com","giuseppegravante.com","giveawayoftheday.com","givemenbastreams.com","googledrivelinks.com","gourmetsupremacy.com","greatestshemales.com","greenvilleonline.com","griffinathletics.com","hackingwithreact.com","hackneygazette.co.uk","halifaxcourier.co.uk","hampshire-life.co.uk","harboroughmail.co.uk","hartlepoolmail.co.uk","hds-streaming-hd.com","headlinepolitics.com","heartofvicksburg.com","heartrainbowblog.com","heartsstandard.co.uk","heresyoursavings.com","hexham-courant.co.uk","highheelstrample.com","historichorizons.com","hodgepodgehippie.com","hofheimer-zeitung.de","home-made-videos.com","homehobbiesdaily.com","homestratosphere.com","hornyconfessions.com","hostingreviews24.com","hotjapaneseshows.com","huffingtonpost.co.uk","hypelifemagazine.com","igualdad.iaa.csic.es","ilfordrecorder.co.uk","immobilienscout24.de","inkworldmagazine.com","intereseducation.com","irresistiblepets.net","italiadascoprire.net","itpassportgokaku.com","jemontremonminou.com","jessicayeahcatch.com","jlwranglerforums.com","johnbeyondnation.com","juliaeachsomeone.com","k-stateathletics.com","kachelmannwetter.com","karaoke4download.com","karaokegratis.com.ar","lacronicabadajoz.com","lancashirelife.co.uk","laopiniondemalaga.es","laopiniondemurcia.es","laopiniondezamora.es","largescaleforums.com","latinatemptation.com","laweducationinfo.com","lazytranslations.com","lemonsqueezyhome.com","lempaala.ideapark.fi","lesbianvideotube.com","letemsvetemapplem.eu","letsworkremotely.com","link.djbassking.live","linksdegrupos.com.br","live-tv-channels.org","liveonlinesports.net","lostcoastoutpost.com","main.sportswordz.com","malverngazette.co.uk","maps.blitzortung.org","maryspecialwatch.com","maturepornjungle.com","maturewomenfucks.com","mauiinvitational.com","medicalstudyzone.com","mein-kummerkasten.de","milforddailynews.com","milfordmercury.co.uk","monkeyanimalporn.com","morganhillwebcam.com","motorbikecatalog.com","motorcitybengals.com","motorsport-total.com","movieloversworld.com","moviemakeronline.com","moviesubtitles.click","mujeresdesnudas.club","mustardseedmoney.com","mylivewallpapers.com","mypace.sasapurin.com","myperfectweather.com","mypussydischarge.com","myuploadedpremium.de","naughtymachinima.com","newhamrecorder.co.uk","neworleanssaints.com","newsonthegotoday.com","nibelungen-kurier.de","northernfarmer.co.uk","notebookcheck-cn.com","notebookcheck-hu.com","notebookcheck-ru.com","notebookcheck-tr.com","nuovo.vidplayer.live","nutraingredients.com","odkrywamyzakryte.com","onechicagocenter.com","online-xxxmovies.com","onlinegrannyporn.com","oraridiapertura24.it","pandadevelopment.net","pasadenastarnews.com","pcgamez-download.com","peeblesshirenews.com","pembrokeobserver.com","pesprofessionals.com","petbook-magazine.com","pipocamoderna.com.br","plagiarismchecker.co","planetaminecraft.com","platform.twitter.com","play.doramasplus.net","player.amperwave.net","player.smashy.stream","playstationhaber.com","popularmechanics.com","porlalibreportal.com","pornhub-sexfilme.net","portnassauwebcam.com","presentation-ppt.com","prismmarketingco.com","pro.iqsmartgames.com","psychologyjunkie.com","pussymaturephoto.com","radiocountrylive.com","ragnarokscanlation.*","ranaaclanhungary.com","readcomicsonline.lol","redensarten-index.de","relogioonline.com.br","remotejobzone.online","reviewingthebrew.com","rhein-main-presse.de","rinconpsicologia.com","rockpapershotgun.com","roemische-zahlen.net","rojadirectaenvivo.pl","roms-telecharger.com","salamanca24horas.com","savespendsplurge.com","schoolgirls-asia.org","schwaebische-post.de","scoutmotorsforum.com","securegames.iwin.com","sexypornpictures.org","sidmouthherald.co.uk","silveradoevforum.com","slateownersforum.com","sloughobserver.co.uk","socialmediagirls.com","socket.pearsoned.com","solomaxlevelnewbie.*","southbendtribune.com","sportstohfa.online>>","springfieldforum.com","starkroboticsfrc.com","statesmanjournal.com","steamunderground.net","stevenfamilyedge.com","stream.nbcsports.com","streamingcommunity.*","strtapewithadblock.*","sudburymercury.co.uk","superfastrelease.xyz","superpackpormega.com","swietaslowianskie.pl","switchbacktravel.com","tainguyenmienphi.com","tasteandtellblog.com","telephone-soudan.com","teluguonlinemovies.*","telugusexkathalu.com","the-daily-record.com","thedailyreporter.com","thefappeningblog.com","thefastlaneforum.com","thegatewaypundit.com","thekitchenmagpie.com","theleafchronicle.com","theoldhamtimes.co.uk","thepublicopinion.com","thescottishsun.co.uk","thesimplifydaily.com","tinyqualityhomes.org","tomb-raider-king.com","totallysnookered.com","totalsportek1000.com","toyoheadquarters.com","tracylocalschool.com","trueachievements.com","tutorialforlinux.com","udemy-downloader.com","unblockedgames.world","underground.tboys.ro","utahsweetsavings.com","utepminermaniacs.com","ver-comics-porno.com","ver-mangas-porno.com","videoszoofiliahd.com","vintageporntubes.com","viralviralvideos.com","virgo-horoscopes.com","visualcapitalist.com","wallstreet-online.de","watchallchannels.com","watchcartoononline.*","watchgameofthrones.*","watchsuitsonline.net","watchtheofficetv.com","weekendletters.store","wegotthiscovered.com","weihnachts-filme.com","whats-on-netflix.com","whitehavennews.co.uk","wife-home-videos.com","wiltshiretimes.co.uk","wirtualnynowydwor.pl","worldgirlsportal.com","www.digitalocean.com","yourhomemadetube.com","youtube-nocookie.com","yummytummyaarthi.com","zakupy-czterykaty.pl","1337x.ninjaproxy1.com","3dassetcollection.com","3dprintersforum.co.uk","ableitungsrechner.net","abogadosrosarinos.com","ad-itech.blogspot.com","airportseirosafar.com","airsoftmilsimnews.com","allgemeine-zeitung.de","ar-atech.blogspot.com","arabamob.blogspot.com","arrisalah-jakarta.com","avene-hebergement.com","banburyguardian.co.uk","banglachoti-story.com","bibliotecadecorte.com","bigbuttshubvideos.com","blackchubbymovies.com","blackmaturevideos.com","blasianluvforever.com","blog.motionisland.com","bournemouthecho.co.uk","branditechture.agency","brandstofprijzen.info","broncathleticfund.com","brutalanimalsfuck.com","bucetaspeludas.com.br","business-standard.com","calculator-online.net","cancer-horoscopes.com","cantondailyledger.com","celebritydeeplink.com","charlessheimprove.com","chesterstandard.co.uk","collinsdictionary.com","comentariodetexto.com","community-scripts.org","conselhosetruques.com","coolmath4teachers.com","cotswoldjournal.co.uk","courierpostonline.com","course-downloader.com","daddylivestream.com>>","dailyvideoreports.net","daventryexpress.co.uk","davescomputertips.com","derbyshiretimes.co.uk","desitab69.sextgem.com","desmoinesregister.com","destakenewsgospel.com","deutschpersischtv.com","diarioinformacion.com","dirtyyoungbitches.com","disneyfashionista.com","download.yasir252.com","downloadcursos.gratis","dragontranslation.com","dragontranslation.net","dragontranslation.org","dunmowbroadcast.co.uk","easyworldbusiness.com","elcriticodelatele.com","electricalstudent.com","ellwoodcityledger.com","embraceinnerchaos.com","envato-downloader.com","eroticmoviesonline.me","errotica-archives.com","essexcountynews.co.uk","exchangeandmart.co.uk","expressilustrowany.pl","filemoon-59t9ep5j.xyz","filemoon-nv2xl8an.xyz","filmpornoitaliano.org","fitting-it-all-in.com","foodsdictionary.co.il","forestryjournal.co.uk","free-3dtextureshd.com","free-famous-toons.com","freebulksmsonline.com","freefatpornmovies.com","freepikdownloader.com","freepressseries.co.uk","friedrichshainblog.de","froheweihnachten.info","gadgetguideonline.com","games.bostonglobe.com","games.centredaily.com","games.dailymail.co.uk","games.greatergood.com","games.miamiherald.com","games.puzzlebaron.com","games.startribune.com","games.theadvocate.com","games.theolympian.com","games.triviatoday.com","gbadamud.blogspot.com","gemini-horoscopes.com","generalpornmovies.com","gentiluomodigitale.it","gentlemansgazette.com","giantshemalecocks.com","giessener-anzeiger.de","girlfuckgalleries.com","glamourxxx-online.com","gmuender-tagespost.de","googlearth.selva.name","goprincetontigers.com","greatfallstribune.com","greenwichmeantime.com","guardian-series.co.uk","hackedonlinegames.com","halsteadgazette.co.uk","heraldtimesonline.com","hersfelder-zeitung.de","higherorlowergame.com","hillingdontimes.co.uk","hochheimer-zeitung.de","hoegel-textildruck.de","hollywoodreporter.com","hot-teens-movies.mobi","hotmarathistories.com","howtoblogformoney.net","html5.gamemonetize.co","hungarianhardstyle.hu","iamflorianschulze.com","imasdk.googleapis.com","impartialreporter.com","indiansexstories2.net","indratranslations.com","inmatesearchidaho.com","insideeducation.co.za","jacquieetmicheltv.net","jemontremasextape.com","jessicachoosemake.com","journaldemontreal.com","journey.to-travel.net","jsugamecocksports.com","juninhoscripts.com.br","kana-mari-shokudo.com","kstatewomenshoops.com","kstatewomenshoops.net","kstatewomenshoops.org","labelandnarrowweb.com","learnodo-newtonic.com","lebensmittelpraxis.de","ledburyreporter.co.uk","lesbianfantasyxxx.com","lincolnshireworld.com","lingeriefuckvideo.com","live-sport.duktek.pro","loritrainingstate.com","lycomingathletics.com","majalahpendidikan.com","malaysianwireless.com","mangaplus.shueisha.tv","mavericktruckclub.com","megashare-website.com","meuplayeronlinehd.com","midlandstraveller.com","midwestconference.org","mimaletadepeliculas.*","mmoovvfr.cloudfree.jp","motorsport.uol.com.br","musvozimbabwenews.com","mysflink.blogspot.com","nationalgeographic.fr","niederschlagsradar.de","nobledicion.yoveo.xyz","note.sieuthuthuat.com","notformembersonly.com","oberschwaben-tipps.de","onepiecemangafree.com","onlinetntextbooks.com","onlinewatchmoviespk.*","ovcdigitalnetwork.com","paradiseislandcam.com","partner.nonamejose.sx","pcmap.place.naver.com","pcso-lottoresults.com","peiner-nachrichten.de","pelotalibrevivo.net>>","petersfieldpost.co.uk","philippinenmagazin.de","photovoltaikforum.com","pickleballleagues.com","pisces-horoscopes.com","platform.adex.network","portbermudawebcam.com","primapaginamarsala.it","printablecreative.com","prod.hydra.sophos.com","providencejournal.com","quinnipiacbobcats.com","qul-de.translate.goog","radioitaliacanada.com","radioitalianmusic.com","redbluffdailynews.com","reddit-streams.online","redheaddeepthroat.com","redirect.dafontvn.com","revistaapolice.com.br","romfordrecorder.co.uk","salzgitter-zeitung.de","santacruzsentinel.com","santafenewmexican.com","scotlandrugbynews.com","scriptgrowagarden.com","scrubson.blogspot.com","scrumpoker-online.org","sex-amateur-clips.com","shortgoo.blogspot.com","showdownforrelief.com","silveradocheyenne.org","sinnerclownceviri.net","skorpion-horoskop.com","smartcarofamerica.com","smartwebsolutions.org","snapinstadownload.xyz","snowboardingforum.com","softwarecrackguru.com","softwaredescargas.com","solomax-levelnewbie.*","solopornoitaliani.xxx","sonymobilityforum.com","southsideshowdown.com","southwalesargus.co.uk","southwestfarmer.co.uk","soziologie-politik.de","stablediffusionxl.com","startupjobsportal.com","steamcrackedgames.com","stourbridgenews.co.uk","stratolinerdeluxe.com","stream.hownetwork.xyz","streaming-community.*","streamingcommunityz.*","studyinghuman6js.shop","supertelevisionhd.com","survivalistboards.com","symboleslowianskie.pl","tapeadvertisement.com","tarjetarojaenvivo.lat","tarjetarojatvonline.*","taurus-horoscopes.com","taurus.topmanhuas.org","tech.trendingword.com","techbook-magazine.com","texteditor.nsspot.net","thecakeboutiquect.com","thedigitaltheater.com","thefightingcock.co.uk","thefreedictionary.com","thegnomishgazette.com","thenews-messenger.com","thenorthernecho.co.uk","theprofoundreport.com","thesavvyexplorers.com","thetruthaboutcars.com","thewebsitesbridge.com","thisiswiltshire.co.uk","thurrockgazette.co.uk","timesheraldonline.com","timesnewsgroup.com.au","tipsandtricksarab.com","torrentdofilmeshd.net","towheaddeepthroat.com","translate.zolatau.com","travelingformiles.com","tudo-para-android.com","ukiahdailyjournal.com","unsurcoenlasombra.com","vdl.np-downloader.com","virtualstudybrain.com","visaliatimesdelta.com","voyeur-pornvideos.com","walterprettytheir.com","warwickshireworld.com","watch-movies.com.pk>>","watch.foodnetwork.com","watchcartoonsonline.*","watchfreejavonline.co","watchkobestreams.info","watchonlinemoviespk.*","watchporninpublic.com","watchseriesstream.com","watfordobserver.co.uk","wausaudailyherald.com","weihnachts-bilder.org","wetterauer-zeitung.de","whisperingauroras.com","whittierdailynews.com","wiesbadener-kurier.de","wirtualnelegionowo.pl","wisbechstandard.co.uk","worksopguardian.co.uk","worldwidestandard.net","www.bankofamerica.com","xn--mlaregvle-02af.nu","yoima.hatenadiary.com","yoima2.hatenablog.com","zone-telechargement.*","123movies-official.net","1plus1plus1equals1.net","45er-de.translate.goog","acervodaputaria.com.br","adelaidepawnbroker.com","aimasummd.blog.fc2.com","allevertakstream.space","allisonargueworker.com","androidecuatoriano.xyz","anguscountyworld.co.uk","appstore-discounts.com","arbitrarydecisions.com","arianathankspecial.com","automobile-catalog.com","batterypoweronline.com","best4hack.blogspot.com","bestialitysextaboo.com","bicesteradvertiser.net","biggleswadetoday.co.uk","blackamateursnaked.com","blackpoolgazette.co.uk","borehamwoodtimes.co.uk","brunettedeepthroat.com","buxtonadvertiser.co.uk","canadianunderwriter.ca","canzoni-per-bambini.it","cartoonporncomics.info","caseyimpactstation.com","celebritymovieblog.com","chillicothegazette.com","clixwarez.blogspot.com","cloudorchestranova.com","comandotorrentshds.org","conceptoweb-studio.com","cosmonova-broadcast.tv","cotravinh.blogspot.com","cpopchanelofficial.com","currencyconverterx.com","currentrecruitment.com","dads-banging-teens.com","databasegdriveplayer.*","dewsburyreporter.co.uk","digitalbeautybabes.com","digitalcameraworld.com","discover.futureplc.com","downloadfreecourse.com","drop.carbikenation.com","dtupgames.blogspot.com","eastlothiancourier.com","ecommercewebsite.store","einewelteinezukunft.de","electriciansforums.net","elektrobike-online.com","elizabeth-mitchell.org","enciclopediaonline.com","eu-proxy.startpage.com","eurointegration.com.ua","exgirlfriendmarket.com","expatexplorer.hsbc.com","ezaudiobookforsoul.com","f150lightningforum.com","filmeserialeonline.org","finanzasdomesticas.com","freelancerartistry.com","freepic-downloader.com","freepik-downloader.com","ftlauderdalewebcam.com","games.besthealthmag.ca","games.heraldonline.com","games.islandpacket.com","games.journal-news.com","games.readersdigest.ca","garylargeavailable.com","gazetteandherald.co.uk","gdl.freegogpcgames.xyz","gewinnspiele-markt.com","gifhorner-rundschau.de","golink.bloggerishyt.in","greatbritishlife.co.uk","hentai-cosplay-xxx.com","hentai-vl.blogspot.com","hiraethtranslation.com","hockeyfantasytools.com","hopsion-consulting.com","housethathankbuilt.com","hucknalldispatch.co.uk","illustratemagazine.com","imagetwist.netlify.app","incontri-in-italia.com","indianpornvideo.online","insidekstatesports.com","insidekstatesports.net","insidekstatesports.org","internetradio-horen.de","irasutoya.blogspot.com","islingtongazette.co.uk","jacquieetmicheltv2.net","jamespatterncamera.com","jeepgladiatorforum.com","juegos.eleconomista.es","juneauharborwebcam.com","k-statewomenshoops.com","k-statewomenshoops.net","k-statewomenshoops.org","lagacetadesalamanca.es","lecourrier-du-soir.com","links.totalsportekl.is","livefootballempire.com","living-magazines.co.uk","livingincebuforums.com","llanfairpwllgwyngy.com","lonestarconference.org","lowestoftjournal.co.uk","ludlowadvertiser.co.uk","m.bloggingguidance.com","marissasharecareer.com","marketplace.nvidia.com","masterpctutoriales.com","megadrive-emulator.com","megankiddifference.com","meteoregioneabruzzo.it","metrowestdailynews.com","mini.surveyenquete.net","moneywar2.blogspot.com","muleriderathletics.com","nathanmichaelphoto.com","newbookmarkingsite.com","news-journalonline.com","nicolehappyoutside.com","nilopolisonline.com.br","northamptonchron.co.uk","northnorfolknews.co.uk","obutecodanet.ig.com.br","oeffnungszeitenbuch.de","onlinetechsamadhan.com","onlinevideoconverter.*","opiniones-empresas.com","oracleerpappsguide.com","originalindianporn.com","osint-info.netlify.app","paginadanoticia.com.br","palmbeachdailynews.com","philadelphiaeagles.com","pianetamountainbike.it","pittsburghpanthers.com","plagiarismdetector.net","play.discoveryplus.com","pontiacdailyleader.com","portstthomaswebcam.com","poweredbycovermore.com","praxis-jugendarbeit.de","principiaathletics.com","puzzles.standard.co.uk","puzzles.sunjournal.com","radioamericalatina.com","readingchronicle.co.uk","redlandsdailyfacts.com","repositoratacadao.cyou","republicain-lorrain.fr","rubyskitchenrecipes.uk","salisburyjournal.co.uk","salmonfishingforum.com","saturnoutlookforum.net","schwarzwaelder-bote.de","scorpio-horoscopes.com","sexyasianteenspics.com","shannoncoldalready.com","smallpocketlibrary.com","smartfeecalculator.com","sms-receive-online.com","snowmobilefanatics.com","southendstandard.co.uk","stornowaygazette.co.uk","strangernervousql.shop","stuttgarter-zeitung.de","supermarioemulator.com","tastefullyeclectic.com","tatacommunications.com","techieway.blogspot.com","thatballsouttahere.com","the-military-guide.com","thecartoonporntube.com","thehouseofportable.com","thewestonmercury.co.uk","tipsandtricksjapan.com","tipsandtrickskorea.com","totalsportek1000.com>>","turkishaudiocenter.com","tutoganga.blogspot.com","tvchoicemagazine.co.uk","unity3diy.blogspot.com","universityequality.com","wakefieldexpress.co.uk","watchdocumentaries.com","watchthematch.online>>","webcreator-journal.com","welsh-dictionary.ac.uk","westerntelegraph.co.uk","whitchurchherald.co.uk","winprivacy.nx1xlab.dev","xhamster-sexvideos.com","youfiles.herokuapp.com","yourdesignmagazine.com","zeeebatch.blogspot.com","aachener-nachrichten.de","adblockeronstreamtape.*","ads-ti9ni4.blogspot.com","adultgamescollector.com","andoveradvertiser.co.uk","aquarius-horoscopes.com","arcade.dailygazette.com","architecturaldigest.com","asianteenagefucking.com","auto-motor-und-sport.de","barranquillaestereo.com","battlecreekenquirer.com","bestbondagevideos.com>>","bestpuzzlesandgames.com","betterbuttchallenge.com","bikyonyu-bijo-zukan.com","brasilsimulatormods.com","bridgwatermercury.co.uk","buerstaedter-zeitung.de","burlingtonfreepress.com","c--ix-de.translate.goog","careersatcouncil.com.au","claireguessthousand.com","cloudapps.herokuapp.com","columbiadailyherald.com","creditcardgenerator.com","currently.att.yahoo.com","dameungrrr.videoid.baby","destinationsjourney.com","dokuo666.blog98.fc2.com","dumbartonreporter.co.uk","edgedeliverynetwork.com","elperiodicodearagon.com","encurtador.postazap.com","entertainment-focus.com","escortconrecensione.com","eservice.directauto.com","eskiceviri.blogspot.com","examiner-enterprise.com","exclusiveindianporn.com","fantasysports.yahoo.com","fightforthealliance.com","footballtransfer.com.ua","fourchette-et-bikini.fr","freepornhdonlinegay.com","gamersdiscussionhub.com","games.mercedsunstar.com","games.pressdemocrat.com","games.sanluisobispo.com","games.star-telegram.com","giessener-allgemeine.de","greenocktelegraph.co.uk","hattiesburgamerican.com","heatherwholeinvolve.com","historyofroyalwomen.com","homeschoolgiveaways.com","ilgeniodellostreaming.*","influencersgonewild.com","insidekstatesports.info","integral-calculator.com","investmentwatchblog.com","iptvdroid1.blogspot.com","jefferycontrolmodel.com","juegosdetiempolibre.org","julieseatsandtreats.com","keysbrasil.blogspot.com","keywestharborwebcam.com","knutsfordguardian.co.uk","kutubistan.blogspot.com","lancasterguardian.co.uk","lancewhosedifficult.com","lansingstatejournal.com","laurelberninteriors.com","legendaryrttextures.com","linklog.tiagorangel.com","lirik3satu.blogspot.com","matthewhotelscience.com","megaplayer.bokracdn.run","metamani.blog15.fc2.com","miltonfriedmancores.org","ministryofsolutions.com","mobile-tracker-free.com","mobileweb.bankmellat.ir","morrisvillemustangs.com","mountainbike-magazin.de","mrfreemium.blogspot.com","myhomebook-magazine.com","naumburger-tageblatt.de","news-und-nachrichten.de","northdevongazette.co.uk","northwalespioneer.co.uk","northwichguardian.co.uk","nudeblackgirlfriend.com","nutraceuticalsworld.com","okuyami-information.com","onlinesoccermanager.com","osteusfilmestuga.online","pamelachangemission.com","pandajogosgratis.com.br","paradehomeandgarden.com","patriotathleticfund.com","pcoptimizedsettings.com","pepperlivestream.online","peterboroughtoday.co.uk","phonenumber-lookup.info","player.bestrapeporn.com","player.smashystream.com","player.tormalayalamhd.*","player.xxxbestsites.com","portaldosreceptores.org","portcanaveralwebcam.com","portstmaartenwebcam.com","poughkeepsiejournal.com","pramejarab.blogspot.com","predominantlyorange.com","premierfantasytools.com","prepared-housewives.com","privateindianmovies.com","programmingeeksclub.com","publicopiniononline.com","puzzles.pressherald.com","rebeccacostthousand.com","rebeccapracticeloss.com","receive-sms-online.info","rppk13baru.blogspot.com","searchenginereports.net","sexyteengirlfriends.net","sexywomeninlingerie.com","singlehoroskop-loewe.de","snowman-information.com","spacestation-online.com","standard-freeholder.com","stevenspointjournal.com","stowmarketmercury.co.uk","streamtapeadblockuser.*","swindonadvertiser.co.uk","talentstareducation.com","tech.pubghighdamage.com","texviewer.herokuapp.com","the-voice-of-germany.de","thechroniclesofhome.com","thehappierhomemaker.com","theinternettaughtme.com","thescottishfarmer.co.uk","thisisoxfordshire.co.uk","tips97tech.blogspot.com","traderepublic.community","travelbook-magazine.com","tutorialesdecalidad.com","valuable.hatenablog.com","verteleseriesonline.com","watchseries.unblocked.*","wiesbadener-tagblatt.de","wiltsglosstandard.co.uk","wimbledonguardian.co.uk","windowsaplicaciones.com","xxxjapaneseporntube.com","yourlocalguardian.co.uk","youtube4kdownloader.com","zonamarela.blogspot.com","zone-telechargement.ing","zoomtventertainment.com","720pxmovies.blogspot.com","abendzeitung-muenchen.de","advertiserandtimes.co.uk","afilmyhouse.blogspot.com","altebwsneno.blogspot.com","anime4mega-descargas.net","aspirapolveremigliori.it","ate60vs7zcjhsjo5qgv8.com","atlantichockeyonline.com","aussenwirtschaftslupe.de","basingstokegazette.co.uk","broadbottomvillage.co.uk","businesssoftwarehere.com","canonprintersdrivers.com","cardboardtranslation.com","celebrityleakednudes.com","childrenslibrarylady.com","cimbusinessevents.com.au","cle0desktop.blogspot.com","cloudcomputingtopics.net","cybertruckownersclub.com","democratandchronicle.com","dictionary.cambridge.org","dictionnaire-medical.net","dominican-republic.co.il","doncasterfreepress.co.uk","downloadtwittervideo.com","dsocker1234.blogspot.com","einrichtungsbeispiele.de","ellenpoliticalfollow.com","enfieldindependent.co.uk","fid-gesundheitswissen.de","freegrannypornmovies.com","freehdinterracialporn.in","ftlauderdalebeachcam.com","futbolenlatelevision.com","galaxytranslations10.com","gamershit.altervista.org","games.crosswordgiant.com","games.idahostatesman.com","games.thenewstribune.com","games.tri-cityherald.com","gcertificationcourse.com","general-anzeiger-bonn.de","greenbaypressgazette.com","hampshirechronicle.co.uk","hentaianimedownloads.com","hilfen-de.translate.goog","hormuz.data-tracking.net","hotmaturegirlfriends.com","inmatefindcalifornia.com","insurancebillpayment.net","intelligence-console.com","jacquieetmichelelite.com","jeanprofessorcentral.com","jennifereconomicgive.com","juegos.elnuevoherald.com","jumpmanclubbrasil.com.br","katherineschoolphone.com","lampertheimer-zeitung.de","largsandmillportnews.com","latribunadeautomocion.es","lauterbacher-anzeiger.de","lespassionsdechinouk.com","liveanimalporn.zooo.club","majorleaguepickleball.co","mansfieldnewsjournal.com","marshfieldnewsherald.com","mediapemersatubangsa.com","meine-anzeigenzeitung.de","minecraft-serverlist.net","moalm-qudwa.blogspot.com","montgomeryadvertiser.com","multivideodownloader.com","my-code4you.blogspot.com","northantstelegraph.co.uk","northernirelandworld.com","northsomersettimes.co.uk","nutraingredients-usa.com","nyangames.altervista.org","oberhessische-zeitung.de","personality-database.com","philly.arkadiumarena.com","photos-public-domain.com","play.mercadolivre.com.br","player.subespanolvip.com","polseksongs.blogspot.com","portevergladeswebcam.com","programasvirtualespc.net","puzzles.centralmaine.com","quelleestladifference.fr","redditchadvertiser.co.uk","renierassociatigroup.com","riprendiamocicatania.com","roadrunnersathletics.com","sandiegouniontribune.com","senaleszdhd.blogspot.com","shoppinglys.blogspot.com","smithandwessonforums.com","smotret-porno-onlain.com","socialanxietysupport.com","softdroid4u.blogspot.com","southwalesguardian.co.uk","stream.googleapiscdn.com","streetfighterv2forum.com","teresapoliticallearn.com","the-crossword-solver.com","thebharatexpressnews.com","thedesigninspiration.com","therelaxedhomeschool.com","thescarboroughnews.co.uk","thunderousintentions.com","tirumalatirupatiyatra.in","tivysideadvertiser.co.uk","tricountyindependent.com","unityassetcollection.com","upscaler.stockphotos.com","ustreasuryyieldcurve.com","verpeliculasporno.gratis","virginmediatelevision.ie","wandsworthguardian.co.uk","warringtonguardian.co.uk","watchdoctorwhoonline.com","wharfedaleobserver.co.uk","workproductivityinfo.com","www.youtube-nocookie.com","actionviewphotography.com","arabic-robot.blogspot.com","blog.receivefreesms.co.uk","braunschweiger-zeitung.de","bucyrustelegraphforum.com","burlingtoncountytimes.com","businessnamegenerator.com","caroloportunidades.com.br","christopheruntilpoint.com","constructionplacement.org","convert-case.softbaba.com","cooldns-de.translate.goog","ctrmarketingsolutions.com","darumasushiantofagasta.cl","depo-program.blogspot.com","derivative-calculator.net","devere-group-hongkong.com","devoloperxda.blogspot.com","dictionnaire.lerobert.com","fantasyfootballgeek.co.uk","fifties-beat.blogspot.com","fitnesshealtharticles.com","footballleagueworld.co.uk","fotografareindigitale.com","freeserverhostingweb.club","freewatchserialonline.com","game-kentang.blogspot.com","games.daytondailynews.com","games.gameshownetwork.com","games.lancasteronline.com","games.ledger-enquirer.com","games.moviestvnetwork.com","games.theportugalnews.com","gloucestershirelive.co.uk","harrogateadvertiser.co.uk","koume-in-huistenbosch.net","krankheiten-simulieren.de","lancashiretelegraph.co.uk","lancastereaglegazette.com","latribunadelpaisvasco.com","mega-hentai2.blogspot.com","messengernewspapers.co.uk","northwaleschronicle.co.uk","nutraingredients-asia.com","oeffentlicher-dienst.info","oneessentialcommunity.com","onepiece-manga-online.net","percentagecalculator.guru","peterboroughmatters.co.uk","pickleballteamleagues.com","pickleballtournaments.com","portclintonnewsherald.com","printedelectronicsnow.com","programmiedovetrovarli.it","projetomotog.blogspot.com","puzzles.independent.co.uk","realcanadiansuperstore.ca","receitasoncaseiras.online","rotherhamadvertiser.co.uk","sataniabatch.blogspot.com","schooltravelorganiser.com","scripcheck.great-site.net","searchmovie.wp.xdomain.jp","sentinelandenterprise.com","seogroup.bookmarking.info","silverpetticoatreview.com","softwaresolutionshere.com","sofwaremania.blogspot.com","storage.googleapiscdn.com","telenovelas-turcas.com.es","thebeginningaftertheend.*","thesouthernreporter.co.uk","transparentcalifornia.com","truesteamachievements.com","tucsitupdate.blogspot.com","ultimateninjablazingx.com","vercanalesdominicanos.com","vintage-erotica-forum.com","whatisareverseauction.com","xn--k9ja7fb0161b5jtgfm.jp","youtubemp3donusturucu.net","yusepjaelani.blogspot.com","a-b-f-dd-aa-bb-ccyh5my.fun","arena.gamesforthebrain.com","audiobookexchangeplace.com","avengerinator.blogspot.com","barefeetonthedashboard.com","barryanddistrictnews.co.uk","basseqwevewcewcewecwcw.xyz","bezpolitickekorektnosti.cz","bibliotecahermetica.com.br","bromsgroveadvertiser.co.uk","chelmsfordweeklynews.co.uk","collegefootballplayoff.com","cornerstoneconfessions.com","cotannualconference.org.uk","cuatrolatastv.blogspot.com","dinheirocursosdownload.com","downloads.sayrodigital.net","eastlondonadvertiser.co.uk","elperiodicoextremadura.com","eppingforestguardian.co.uk","flashplayer.fullstacks.net","former-railroad-worker.com","frankfurter-wochenblatt.de","funnymadworld.blogspot.com","games.bellinghamherald.com","games.everythingzoomer.com","greatyarmouthmercury.co.uk","helmstedter-nachrichten.de","html5.gamedistribution.com","interestingengineering.com","investigationdiscovery.com","jilliandescribecompany.com","kidderminstershuttle.co.uk","mailtool-de.translate.goog","motive213link.blogspot.com","musicbusinessworldwide.com","noticias.gospelmais.com.br","nutraingredients-latam.com","photoshopvideotutorial.com","puzzles.bestforpuzzles.com","quesonlosvaloreseticos.com","recetas.arrozconleche.info","redditsoccerstreams.name>>","ripleyfieldworktracker.com","riverdesdelatribuna.com.ar","sagittarius-horoscopes.com","skillmineopportunities.com","stroudnewsandjournal.co.uk","stuttgarter-nachrichten.de","sulocale.sulopachinews.com","thelastgamestandingexp.com","thetelegraphandargus.co.uk","tiendaenlinea.claro.com.ni","todoseriales1.blogspot.com","tokoasrimotedanpayet.my.id","tralhasvarias.blogspot.com","watchimpracticaljokers.com","whowantstuffs.blogspot.com","windowcleaningforums.co.uk","wisconsinrapidstribune.com","wolfenbuetteler-zeitung.de","wolfsburger-nachrichten.de","yorkshireeveningpost.co.uk","buckscountycouriertimes.com","chardandilminsternews.co.uk","charlottepilgrimagetour.com","choose.kaiserpermanente.org","cloud-computing-central.com","cointiply.arkadiumarena.com","constructionmethodology.com","cool--web-de.translate.goog","denbighshirefreepress.co.uk","domainregistrationtips.info","download.kingtecnologia.com","dramakrsubindo.blogspot.com","elperiodicomediterraneo.com","embed.nextgencloudtools.com","evlenmekisteyenbayanlar.net","flash-firmware.blogspot.com","games.myrtlebeachonline.com","ge-map-overlays.appspot.com","happypenguin.altervista.org","helensburghadvertiser.co.uk","iphonechecker.herokuapp.com","kathyinformationwhether.com","leightonbuzzardonline.co.uk","littlepandatranslations.com","lurdchinexgist.blogspot.com","newssokuhou666.blog.fc2.com","northumberlandgazette.co.uk","optionsprofitcalculator.com","parametric-architecture.com","pasatiemposparaimprimir.com","practicalpainmanagement.com","puzzles.crosswordsolver.org","redcarpet-fashionawards.com","redhillandreigatelife.co.uk","richardquestionbuilding.com","runcornandwidnesworld.co.uk","rupertisdivingintoocean.com","saffronwaldenreporter.co.uk","somersetcountygazette.co.uk","sztucznainteligencjablog.pl","thewestmorlandgazette.co.uk","timesofindia.indiatimes.com","watchfootballhighlights.com","watchmalcolminthemiddle.com","watchonlyfoolsandhorses.com","your-local-pest-control.com","zanesvilletimesrecorder.com","barkinganddagenhampost.co.uk","centrocommercialevulcano.com","conoscereilrischioclinico.it","correction-livre-scolaire.fr","economictimes.indiatimes.com","emperorscan.mundoalterno.org","games.springfieldnewssun.com","gps--cache-de.translate.goog","imagenesderopaparaperros.com","lizs-early-learning-spot.com","locurainformaticadigital.com","mimaletamusical.blogspot.com","net--tools-de.translate.goog","net--tours-de.translate.goog","pekalongan-cits.blogspot.com","publicrecords.netronline.com","skibiditoilet.yourmom.eu.org","springfieldspringfield.co.uk","teachersguidetn.blogspot.com","tekken8combo.kagewebsite.com","theeminenceinshadowmanga.com","watchonlinemovies.vercel.app","wattonandswaffhamtimes.co.uk","www-daftarharga.blogspot.com","youkaiwatch2345.blog.fc2.com","bayaningfilipino.blogspot.com","beautypageants.indiatimes.com","becclesandbungayjournal.co.uk","braintreeandwithamtimes.co.uk","counterstrike-hack.leforum.eu","dev-dark-blog.pantheonsite.io","dumfriesandgallowaylife.co.uk","educationtips213.blogspot.com","fun--seiten-de.translate.goog","hortonanderfarom.blogspot.com","jeremyparticipantanything.com","panlasangpinoymeatrecipes.com","pharmaceutical-technology.com","play.virginmediatelevision.ie","pressurewasherpumpdiagram.com","thefreedommatrix.blogspot.com","thetfordandbrandontimes.co.uk","thetottenhamindependent.co.uk","walkthrough-indo.blogspot.com","web--spiele-de.translate.goog","wojtekczytawh40k.blogspot.com","bordercountiesadvertizer.co.uk","clactonandfrintongazette.co.uk","comousarzararadio.blogspot.com","coolsoftware-de.translate.goog","hipsteralcolico.altervista.org","kryptografie-de.translate.goog","maldonandburnhamstandard.co.uk","mp3songsdownloadf.blogspot.com","noicetranslations.blogspot.com","oxfordlearnersdictionaries.com","pengantartidurkuh.blogspot.com","photo--alben-de.translate.goog","readgraphicnovels.blogspot.com","rheinische-anzeigenblaetter.de","thelibrarydigital.blogspot.com","touhoudougamatome.blog.fc2.com","watchcalifornicationonline.com","wwwfotografgotlin.blogspot.com","bitcoinminingforex.blogspot.com","cool--domains-de.translate.goog","pickcrackpasswords.blogspot.com","safeframe.googlesyndication.com","sozialversicherung-kompetent.de","utilidades.ecuadjsradiocorp.com","akihabarahitorigurasiseikatu.com","darlingtonandstocktontimes.co.uk","deletedspeedstreams.blogspot.com","freesoftpdfdownload.blogspot.com","games.games.newsgames.parade.com","insuranceloan.akbastiloantips.in","richmondandtwickenhamtimes.co.uk","situsberita2terbaru.blogspot.com","such--maschine-de.translate.goog","games.charlottegames.cnhinews.com","loadsamusicsarchives.blogspot.com","pythonmatplotlibtips.blogspot.com","ragnarokscanlation.opchapters.com","tw.xn--h9jepie9n6a5394exeq51z.com","hollywoodhinditracks2.blogspot.com","papagiovannipaoloii.altervista.org","softwareengineer-de.translate.goog","harwichandmanningtreestandard.co.uk","rojadirecta-tv-en-vivo.blogspot.com","thenightwithoutthedawn.blogspot.com","burnhamandhighbridgeweeklynews.co.uk","tenseishitaraslimedattaken-manga.com","wetter--vorhersage-de.translate.goog","wymondhamandattleboroughmercury.co.uk","hardware--entwicklung-de.translate.goog","sharpen-free-design-generator.netlify.app","a-b-c-d-e-f9jeats0w5hf22jbbxcrpnq37qq6nbxjwypsy.fun"];
    const collectArglistRefIndices = (out, hn, r) => {
        let l = 0, i = 0, d = 0;
        let candidate = '';
        while ( l < r ) {
            i = l + r >>> 1;
            candidate = scriptletHostnames[i];
            d = hn.length - candidate.length;
            if ( d === 0 ) {
                if ( hn === candidate ) {
                    out.add(i); break;
                }
                d = hn < candidate ? -1 : 1;
            }
            if ( d < 0 ) {
                r = i;
            } else {
                l = i + 1;
            }
        }
        return i + 1;
    };
    const indicesFromHostname = (out, hnDetails, suffix = '') => {
        if ( hnDetails.hns.length === 0 ) { return; }
        let r = scriptletHostnames.length;
        for ( const hn of hnDetails.hns ) {
            r = collectArglistRefIndices(out, `${hn}${suffix}`, r);
        }
        if ( $hasEntities$ ) {
            let r = scriptletHostnames.length;
            for ( const en of hnDetails.ens ) {
                r = collectArglistRefIndices(out, `${en}${suffix}`, r);
            }
        }
    };
    const todoIndices = new Set();
    indicesFromHostname(todoIndices, scriptletGlobals.origins[0]);
    if ( $hasAncestors$ ) {
        for ( const entry of scriptletGlobals.origins ) {
            if ( entry.i === 0 ) { continue; }
            indicesFromHostname(todoIndices, entry, '>>');
        }
    }
    // Collect arglist references
    if ( todoIndices.size ) {
        const arglistRefs = /* 13440 */ ["2045","-2046","1958,1959","536","1118,1858","1856","1794","60","223","588,730","60,128","3128","128,492,612,892,1213,1214","265","1219,2305","1858","1387,2699,2700","60,612,923,3890","1859,2385","265","60,1573","265","265","265","2959","-61,-2046","3618,3619","62,521,622,630,2180","551,2901,2902","536,622","2138","1454","676,1860","265","3394","1145","2299","265,560,1972","243","646,1214,1277","1038","265","265","265","-264,-2953,-2954,2959","265","-2046,3199,3200,3201,3202,3203,3204,3205,3206,3207,4153,4154,4155,4156,4157,4158,4159","60","60,521,571,575,576,577,578,1858","128,1086,1087,1088,1089,1090,1091","265","3151","1118","521","1856","128,830","784","3409,3410","1858","1118","2070","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,521,1793,1794,1795,1860","518","237,238","60,2567","1958","243","543","243,550","543,571,706,928","237,558","128,2126","2144,2145,2146,2147","327,850","1573","734","4172","1118","508","265","60","60,563,1118,1859,2012,2013","-2046","-2046","128,612,892,1303,1857","3795","60,622","1958","60,892,1304","60,511,521","740,830","265","518","1063,1377","262,276,687,821,1958,1959","2935","-243,1449","265","60","62,1861","265,1958","128,536,543,645,892,1480","243","62,63,535","354,355","2659","3695","63","771,1881","62,771,3935,3936,3937,3938,3939,3940","1794","1859,2385","2001,3746","1859,2385","1862,3054","262","1253,3795","491,4061","265","793","550","492,622","60,1161","2433","3838","518","265","2067","237","237","265","2068","265","-243,1449","60,3970","265","60,128,1118,1650,1651","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,1793,1794,1795","734","128,536,543","1859","521,536,766","60,571,1794","932","265","60","2071,2072","265","3057","128","265,1384,2772","265","60,61,62,63,2014","866","4104","265","521,589,617","265","1958,1959","1376","1294","1794","-2046","1118","2299,2300","2311","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,1793,1794,1795","1388","2400","265","1241,1812","60,492,521","60,113,1683","1118","265","3061","60,61,62,63","265,1164","687","60,923,939,2344,2841","265","275","1387","2414,2415,2416,2417","2277","714","60,830,2712","60","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","60,563","3277","521,955","543","243","1573","1027","3325","600","962","1219,1459","1967","1342","1860","60,128,536,689,729","1262,1298,1573,2824","590","734","544,1118,2920","60","912","1219,1537,1860,2455","60,3320","1696,2910","1932","1118","623","1960","1958","232","1958,1959","3725","1958","515,516,1958","563,564","4163","-2046","734,762,1826","526","-2046","237,1938,1939,2621","2437,3245","265,488,1383","848,2625","543","3093,3094,3095,3096,3097,3098,4198,4201","3934","558","3852","255,2241","265","63,734","1958,1959","2316","1958","3377","2581","2589,2720,2791","1932","1482","60,563,2012,2013","60","-2046","532,736,948,949","1553","511","60,128,612,892,1303,1857","128,1301,1302,1858","4120","1606","265,527","1573","1858","3517","558,2650,2651","602,750","265,518","262,276,518,687,755","1359","543,643,1118,1794","265,1380","-243,1449","1818","60,1434,1857","1794","734,1389,2557","1858","-243,1449","1445","-243,1449","1274","1958,1959","521,536,644,766,976","1313","243","1939","1573","60,3288","1573","63,691,734","734","1976","1263","1263","1263","734","63","60,760,1366","707","565,1222","3403","1219,1752,2455","3409,3410,3770","421,422","597","521,597,622","2150,3357","2751","265","1794","265","3029","853,854","60,1573","128","3823","60,128","617,734,1297","982","734,1794,1826,2034","830","265","1573,1575,1576,1577","-2046,3729,3730","3966,3967","1794","1860","1118,1245,1246","265,1958","265","2258","237","1958,1959","60,962,1859,2343","1939","1035,1857","265,1384,1807","823","3088,3089","60,923,2344","265","255,842,2299,2523,3105,3106,3107,3108","265","3617","1794","622","60,3970","60,1707","2746","304,305","267,268,2713","543,597,622,987","-2046","243","521,536,766","60","-552,-2902,-2903","60","60,553,622,718,766,848,888,901","3522","3717,3718","1436","1932","60,1020","265,915,1290","63","1573","659,1232","691","1932","1410","-2046","265","60","569","60,1118,1859,1871","3766","622,1794,1859","265","2210,2211","622","1958,1959","60,565,1863,2031","1118","1794","304","226,1752,1958","128,1857","1535,1536","1890","1958,1959","60,571,603,604,605","621","3065,3066","1857,1858,1859,1862","1958,2842","1958,2842","3269,3270","60,62,740,1241","60","915","113","60,1858","734","60,64,65,66,67,68,69,1118,1794","605","521,536,622,766","1859","60,646,1277","63,734,3713","646,1214","2280","241","2108,2109,2110,2111,2112,2113","1223,1224","1857","255,3402","1939","2068","1890","1859","939,2344","939,2344","74,75,265,1379,1386,1958,1959,2657","2478","538","526,1958,1959","750,1306","518,1932","636","3976,3977","60","60","60","265","243","1573","70,71","60,1118","2317","63","1794","1794","361,518","830,1859,1864,2020,3100","1573","1880","734,1840","1859","734,1692","1573","70,71","60,734","734,760,1001","1958,1959,3616","3990","1794","1118","622,689,3293,3295","793","1890","588","1219","60,128","1174","514","3112","1245","1395","610,734","265","-2046","60","1459","265","265","771","63,262,734,2485,2486,2487,2488","1958,1959","1976","1298","1643,1659,1660","2672,2673","734","60,622,1860","1573","1573","265","518","-2046","60","734","518","265","1971","1856","1020,1197","60,734","643","1573","-2046","2982","63,734","1656,1705,1725,1756,1757,1758,1759,1760,1761,1762,1763,1764","1656,1705,1725,1756,1757,1758,1759,1760,1761,1762,1763,1764","1822","60","60,1890","3021","964","1859","1890","60,1890,1891","1860","2808","60,128,1219","1275","1939,4118","4091","4091","60,3928,3929,3930,3931,3932,3933,3976,3977","4091","60,622,1857,1859","558,1921","1364","1928,4024,4025","1707,2989,2990,2991","1573","842,2298,2339","3361","265","3341","-2046","60,716","563","60,1794","60,64,65,67,68,69,1794","60","60,563,1118,2012,2013","617","1206","535,543,623","1364","3194","1958","1254,3795","1436","1573","222","128","60,1794,3316","771,1700,1701","60,553,740,830","622","2295","563,1072","1858","265","128,830","4040","1118,1868","1856","488,528,1383,1802","3757,3758","969","558","798,1854","1859","60,1794,3316","1958","521,867","4040","1824","1794,3510","3175","543,2690","521","1118","1118","-243,1449","265,512,513,514,1376","1573","265","237","2360","60,1860","597,1857","617,691,1149","265","265","3417","3417","1573","1958,2006","60","3168","1955","1902","1059","990","3583,3584,3585,3586,3587,3588,3589,3590,3591,3592","571","612","734","578","-2062,2062,4117","60,536,694,713,714","582,713","582,713","60,716","1752,1958,1959","-2046","491","2352,2353","734,3047","1856","1573","63","734","60","-2046","1118","1859,2385","308","2508","60,1857","4197,4198","-2046","2765","2508","1958","2508","774","2508","3709,3710","2508","2508","733","60","1573","2508","70,71","70,71","1958,1959","255,2104,4193","804,1958","265","243","128,543,892","60","-2046","547","855,856,857","738","1928","1606,2698","60,716","622","1890","4191","3962","60,2717","128,543,553,612,644","60,2025,2027","2905","1860","60,2082","2557","237,2621","2523,3105","-264,-2949,-2950,-2951,-2952,2959","60","571,1861","60","1857","70,71","128","1858","2900","237","103,771,3194,4022","2346","60","3067","491,1516,1517","518","60","1858","543","4103","2910","1307,1605,1656,1771,1772,1773,1774,1775,1776,1777,1778,1779,1780,1781,1782,1783","734","643","553,622,1139,1140,1141,1859,1860","-2046","1976","60,716","128,536,543,622,729,987","867","706,1904,1905","3169,3170","802,803,1859","60,1858","1104","265,1958","60,616","597","60","70,71","1579,1580","265","1860","521,536,1860","265","265","265","265","265","265","265","265","265","1909","730,771,1656,1705,1708,1713,1714,1715,1756,1757,1758,1759,1760,1761,1762,1763,1764","619","2910","2242","582","771,1656,1705,1709,1710,1711,1712,1756,1757,1758,1759,1760,1761,1762,1763,1764","734,1573,1819,1820","734","565","2589","1959","740,830","740,830","740,760,830,2463","740,830","558","1870","550","1593","1197","2859","2049,3767,3768","581,1232,1233","1794","643","243,1588,1589","1081","1932","4119","1958,1959","1099,1109,2599","1752,3958","265","2049","1958,1959","265","1174","265,518,1377","935,1542,1655,1656,1657","60,565,1863,2031","793","1436","128,892","1958,1959","63,563,659,691,734,2358,3625","1859","1858,1868","880","610","265","1313","1859,2385","622,1060","60","60,128,622,892","1159","1507","1381,3344","1958,1959","3117","265","60","60","1858","63","1958,1959","-264","1519","3511","93","1364","905,2806","60,128,892,1707","1202","1118","1794,1859","528","1025","521","1858,1863","60,2344","1864","1857","60,1892,1895","550,2329,2330","1958,1959","60","571,1857","1861,1862","60,565,622,740,1118,1794,-1795,1857,1890,3243","1890","638,639","816,817,818,819","60","547,816,817,1034,1794,1859","2611","2319","60,61,62,63,2014","262,276,1958,1959","511","60","255","60,1307,2620,2626","1216","1815","1857","1794","696,1288","308","622","60,659,691,1890,2047,2874,2875","2157","1804","1955","820","265","113,1765,1766,1767,1768,1769,1770","3771,3772","1573","128","1325","1958,1959,4050","2575","521,955","2859","60","70,71","1066,1067","734","734","734","60,830,1794,2712","103","-304,-2046","3865,3866,3867","1336","548,571,750","734","1857","2562","237,955","565,1794,1890","70,71","597,991","1573","274,3387","521,1122","128","128","60,3316","359,360,2435,2436,2437,2438","1602","60,734","128,243,591,592,593,594,595,596","565","-2046","60,3405,3797","2445","547,576,643,1118","70,71","1861","70,71","1118","1024,2354","262,1015,1021,1022","623,749,750","3617","60,617","60,1858","581,607","1573","70,71","830,1118","771","70,71","691","60","60,1118,1794,2180,2242","1573","1118","1429","60","60,1858","787","3294","558,4094,4095","1901","231,3981","550,856,3280,3281,3282,3283","128,644,892,1860","-2046","60","60,128,536,1857","128,892","1020,1615","2816","3813","543,629","1955","4131","518","1976","1794","1858","521","2387","714,1053,1401,1794","771","63","2160","60,2707","771","60","771","1573","-2046","1857","3456","1794","2151","1522","3839","532","-2046","1867","547,1138,1858","1542,1746,1747,1748,1749","3769","243,1588,1590","2358","734","514,1449,1573","-2046","763","-2046","243","581,727","60,1794","1858","554,556","60,1794,2024","1856","1873","128,543","265","2164","1573","645,1857","265","543,1103","1422","3260,3261","4194","265","2975,2976","70,71","878,996","558","3523","491,1901","60,2999","798,1078,3571","3528,3529","226,1752,1958","-2046","1860","622","60,63,1794","1484","1020,1615","734","1292","-2046","728,748","265,1164","766,1216,1856","128,830","1020","-2046","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,1793,1794,1795","1794,1859","1859","3617","265","825","892,1033","128,892","1707,2989,2990","923","60,563,1118,2012,2013","60,563,1118,2012,2013","565","1573","3239","536","1857","265","60","1573","70,71","734","60,563,1118,2012,2013","60,563,1794,2012,2013","-2949","3032","1118","60","60,563,1794,2012,2013","1794","1958","1134,1396","60","510","60","2620","62,1924,1925","492,733","771","1939","1908","543,730,871","243","1118","1869","265,528","60,1118,2739,3314,3315","1842","1118","1118","1794","3260","610","727,2705,2706","1857","237,3632","518","128,1580","2063","549","60,1794,2788,3316","771","734","2504","598","734","1118,1859","60","-2046","1213","698","528","734","1794","956,957,1794","60,1656,1697,1756,1757,1758,1759,1760,1761,1762,1763,1764","1858","842","60,1118,2739,3314,3315","1794","1857","1890","1573","1858","1861","2316","60,61,830,1859,3251","128","2660","370,371","2410","609,1932","2568","1794,1819","628,734","2268,2269","582,694,714,734","1573","535,543,623","60","1573","1573","750","659,691,734","659,691,2041","1958,1959","4133","1860","3175","548,551,905,1840,3799","1794","-2046","1887,1889","1573","1859","3629","1361","1573","1858,1859","3709","3709,3846,3847","60","581,734","60","1864","1364","1794,3538,3539,3540,3541","128,1546","-264,-2949","1573","70,71","1573","3596,3597","1013","1573","237","60,582,734","1794,1860","818","60,830,1118,1794","3011,3012","1857","1020","60,1118,2739,3314,3315","734","1859","1573","1794","724","63,492,543,1823","70,71","1794","265","1573","1495","1858","1313","1219","734","60,1859","1107","2439","944","60","1573","1389","942","579","1858","2479","597","60,536,694,714,715","60,536,623,713,715,940","60,536,694,713,714,715,716","2379,2380,4124","60,536,694,713,714","1958,1959","1904","265","912","1361","532","3162,3163","2456,2457,3166","549","60","1958,1959","1857","265","734","691,734,1573","734,1359,1454","2730","63,691","63,716","734","63,691","3762","63,1902","734","3973","691","622","734","60,1857","-266","-266","549","1573","1298","60,1072,1171,1707,3264","60,1857","738","1859,2385","1859,2385","265,331,488,1803","4067,4068","60,740,1118","734,1826","63,734,1859,2358","1118","734,1573,2082,3327","2082,3809","70,71","60","70,71","265","1108","798","1958","511","128","597","610,734","60,622","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,1793,1794,1795","3638,3639","543","-2046","1857","1932","1325","2573","234,235,237,238","1184","60,1794","521,829,830,939","107,108,109,110,3906","1958","1328","521,3291","734","1156","1794,1819","1357","60,62,553,740,830,1241","2767,2768","514","1573","60,1071,1860","2298,4097","265,560","265","60","1794","93","60,691,760,997,2052","128,892","1251","60,2026,2027","521,1858","1858","691,1118,1794,3472","518","912","352,353","1573","734","532","536","761","1857","60","60,620","734","3150","1971","1573","2787","1955,2235","265,1183","1222,3696","740","63,849,3310","1859","1573","265","734","1118","3645","1858","1573","4177","237","1794","2358,2620","2068","60,3797","60","3003","1573","2157","1932","2053,2059","1573","518,1958","643","60,521,1278,1858","1364","548,610,734","60","1573","2510","3923,3924","60,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,892,1118,1774,1775,1778,1784,1785,1786,1787,1788,1789,1790,1791","1955","734","2204","1928","265,757,1063","60,1216,1862","1573","265","1361","60","1955,1958","734","1794","2085,-3623,3623,3624","1958,1959","60,1857,1858,1859","63","734","734","60","610,734","605,879,3895,3896,3897,3898","543","60","714","734","734","60","385","265","-2046","536","1958,1959","1352","60","1573","2516","2974","128","1327","935","265","3732","60,2127","1861","3174","740,1595,3738,3742,3743","60,605,879","1818","60,597","691","656","2369","1669,1670,1671","469","3537","3413,3414","491","3635,3636,3637","2148","60,1602","128,892","265","1859","1860","1826","-2046","2434","1958","3214,3215","740,830","740,830","932","514,734,981","254","3720","3252,3253,3254,3255,3256","1858","128,830","734","734","60,3762,3763,3764,3765","2049,3767,3768","1573","1858","1958","1573","2910","60,622,892,1304,1856","771,2613,2896,2897","1207","128,892,1647","543,688","1573","689","1794","789,790,791,1752","1864","623,647,1295","915","1865","1958,1959","1794","265,489","60,128,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,237,1793,1794,1795","958","558","2965","935,1542,1655,1656,1657","376,1675,1676","60","60,1794,3649","60,1794","60,565,1863,2031,2032,2033","4182","492","3954","1097","63","1172,2174","265","1857,1858,1859","521,689","1084","691","1547","1066,1067","1566","128,1742","1364","2347","1472","1262","647,648,2418","2141","60,3099","-243,1449","1929","60,1118","63,734,2281","60,243,706,1858","734","521,547","612","1578,1579,1580","70,71","349,350","1848","734","771,3443,3444","1389","1115","265","1454","563,714,734","-2046","93","1066,1067","60","1303","607,1127,1128","1490","265","1864","771,2023,3982","1860","1978","1923","563,734","1313,1813,1814","1857,1864","2441","544","707,1856","-298","543,686","60,706","60","70,71","1860","2759","1052","-2046","528,531","60","60,63,103,1794,2035","60,63,103,1794,2035","1857","771,842,1752","771,842,1752","60,63,563,1794,2012,2013","60,62,553,740,830,904,1241","1819,1890","2312,2313,2314","4038,4039","60","3578","1794","265","-2046","128,543,892,893,894","60,1794,2747","128","60,965","1573","550","578,817,1222","128,955","1890","60","1406","-1893,-1895","1362","3069","4152","1901","60","1118,1220","1378","1857","60","933,1580,1582,1583,1586","3576,3577","237","549,2383","1573","1573","-2955,-2956,-2957","63,1818","3548","2859","3998","610,623,1329","582","70,71","942","543","734","771,1835","750,1306","3252,3253,3254,3255,3256","1860","1047","60,548","2414,2415,2416,2417","734","734","60","-2046","60","1857","1559,1573,1654","1860","3579","60,923,2344","605","1859","60","1020","1857","1118","734","1365","1939","2491","2978,4115","4114","740","2020","771","128,1656,1706,1707,1756,1757,1758,1759,1760,1761,1762,1763,1764","678","1859","1959","62","60,904,1391","1118","382,383,1703,2080","60,1799,1901","650","2584","2252","1857,1859","1860","60","830,1860,2511","60,1118","1573","689,1859","1924,1925","1117","1118","1667,1794","265","492","1078","734","678","60,3797","912,2270","1858","1118,1794","548,582,694","734","1890","60","3826","60,1794","605","1794","558","1118,1858","265","60","617,1858,2242","60,3512","1252","550,856,3280,3281,3282,3283","60,2817,2818","128,558,691,734,1118,1794,2177,3278,3279","2031","1428","3864","830","1857","60,563,1794,2012,2013","60","3969","456,457","1573","905","63","1573","1890","60,1858","2703","739,1794","1858","1857","60,691,1794","1794,3538,3539,3540,3541","1118","2562","4090","1573","877,878","1794","691","265","62,581,597,610,706,941","514,2505","558,1528,2683","1858,1859","571,1870","4194","4194","4194","4194","4194","4194","734,1887","265","2687","842","1066,1067","842","691,734","1860","1118","553,1141,1859","547","3137,3138","3762","1573","734","1573","1823,3921,3922","597","2453","1858","63,60","3347","2755","1095","128","4047","1573","620","617,1861,2242","1573","60","1055,1056","60,1892,1895","734","1364","1623","1298,1573","2068","3891","2640","60,582,734","63","1573,1924,1925","1908","1573","550,1958","643","1859","571","237,558,2787,3468","2136","1958","605","1932","1573","647","597","226,1752,1958","1063","1958,1959","1573","265","1967","1222,3696","675,676,677,1860","1084","734","1924,1925","1958","1958,1959","3617","-2046","60,766","237,3193,3194,3195,3196,3197","842,1752","3992","810","1236","2792","-2046","1078,2517","912","403","1573","2918","558,1921","265","1436","-2046","1573","1325","1859,2553","3819","1857","536","734","1251","2572","734","60","597,869,870,1860","128,1605,1606,1607,1608,1609,1610","530","60,563,1118,2012,2013","2891,2892,2893,2894","544,942","60","63","734","265,1381","676,677,1860","1494","237","2910","842,3194","-61,-1795,-1877,-1878,-1879,-2046","237","1669,1670,1671","792","1958","492,889","892,1860","691","734","1051","518","755","237","1216,1341","1752","3076","1864,2570","226,1752,1958","1325","341,342,468","1858","3101","1161","1963","892","892,1422,1860","128","452","647,2393","733","734","3114","1859","1357","60,1892,1895","2792","3300,3301","1540","1858","543,622","610","2722","581","1425","1901","1573","128,1605,1606,1607,1608,1609,1610","265","547","1857,1858,1859,1860","622","491,771","2316","1860","1439","128","265","295,296,1958,1959,3886,3887","60","643","62,63","734","86,1573,2880","-61,-62,-63,-64,-2015","1107","1858","1857,1858,1859,1860","676,677,1860","60,1347","1573","1339","1923","2927,2928","60","60,734,1107,1794,1859,2736,2737,2739,3316","60,62,734","771","63","-264,-2949","734","1652","60,61,62,63,2014","1857","3212,-3214","1794","1118","1858","1862","60","265","1958","-2046,2156","1818","3800","1118","1118","1794,3547","265","734","1860","265","3686","1364","4105","60","128,243,707","1180","1857","1857","3252,3253,3254,3255,3256","60,1305","734","641,761,815","1219,1860,2305","696,2354","1547,1573","1573","265","1958","788","809","818","1917","60","60","1733","1858","1958","675,676,677,1860","1959","3617","1219,2464","1752","1426","-2046","-2046","2697","1573","1573","3656","77,78,79,80,81,82,83,84,85","1958,1972","822","2325,2328","905","2579","1364","1573","1932","1858","771","2018","1857","1364","60,690,830,1118,1890","1958,1959","-61,-1223,-1795,-2046","1364","690","1364","1364","1364","1861","1573","521,872","3363,-3365","1053","265","2910","265","60,2969,2970","4057","2040","1389","265","2802","2795,2796,2797,2798","734","1313","1025","543,1118","599,600","62,1890","1857","1958","1573","62,734","532","3182,3183","60,63","60","60","734","3337","1348","1794","1958","1860","1858,1859","605","734","1219","701,1553,1554","650","3968","3968","3968","1573","774","60,774,1798","3845","1861","1436","734","1573","1924,1925","818,3154","1818,1857","1015","2351","706,1904,1905","63","2401","229","3650","60","771","1573","2633,2634","2919","2054","1856","1917","2128","1955","1573","1573","1955","526","103","1240","1860","63","63,1902","740","734","734","734","1924,1925","734","3762","60","63,1902","60,62,63,3488,3489,3490","3762","2449,2526,2527","734","63","776","740","734,1901","1455","734","734","63","659","597","734","734","63,691,866","3469","1927","128","1858","1573","265","734","1901","691","265","60","60","1858","2508","2508","2508","1325","734","60,734,1118,2739","1573","1020,2205","1752","1859,2385","1859,2385","1859,2385","103,4027","544","1941","1111","1112","521","2077","2508","1859,2385","2508","1667","265","970","1573","233","734","734","2508","1560,1561,-1563,1563","1573","325,326","1958","1932","691","60,1573,3754,3755","243","60","2320","1573","2063,4117","2793","597","1573","2734,2735","128,892,2407,2408","60","1860","1858","2807","1859","1958","1348","521","1859,2791","1602","1573","1364","60,2874","563","239,319","265","2137","565,829","265,1063","3747","3812","4086","4086","440,441","63","63,691,1118,1859,2358","1519","1364","2391","770","237","771","60,1794,3316","2910","1118","734","60","128,892,1366","1860","3252,3253,3254,3255,3256","1222,3696","771","1958","1958","3329","60","60,1075","-2046","558,676,1245,1826,1838","60","1794","3574,3575","771","563","60,1056,2021","2835,2836","793","3068","-2949","536,645","1332","691,1084","60,2348","60","656","1118,1858","60,1118,1573,1794,2364,2880","60,1857","60,645","60","3904","1860","608","536","60","1932","1118","60,532,1368","1435","597","1465","3876","771,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,3876","1890","2908","2847","1077","1955,1978","610,706","3818","514,1573","2075","1859","1857","1187","1860","1298,1361","1328","971,972,1958","103,4071,4072","935,1542,1655,1656,1657","1958","-2046","1794","1416","518","1003","1972","3694","1007","60,718,766,848,888,901","1392","486,1808,1976","60,1794","1958,1959","1794","989","1857,1858","2688,2689","265","1222,3696","63","1857","1573","734,1573","60","60,1492","1573,2596","-61","2912","265","734,1305","1573","2474","962,1858,2177","1862","1915","1695","526,2347,4123","63","1013","1573","1019","610","1245","60","2181,2182,2183,4162","-2046","558,1469,1573,1921","912","60","734","1924,1925","578","536","265","1860","1857,3155,3265","1436","1424","771","1020,1615","1573","2910","1950,1951,1952,1953,2002","632","1833","-2046","622","1573","2512","265","553,622,1139,1140,1141,1859,1860","265","1606","563,714","1958","1958","734","650,727,734,848","912","1573","-129,-537,-544,-623,-730,-988","1963","1857","691","265","771","1932","2909","1958,1959","237","265,526","-2046","937","1606","63,691,1573","1573,1794","60,64,65,66,67,68,69,1118,1794","3431","1573,3148","-243,1449","60,691,734","597","706,798,1329","60,622","60,535,623,655,656","734","714","610","734,1001,2431","60,945","3437,3438","1823","548,622,691,734","622,734","624,625","60,536,553,3601,3602,3603,3604,3605","60,536,553,3601,3602,3603,3604,3605","60,536","60,536,553,3601,3602,3603,3604,3605","60,536,553,3601,3602,3603,3604,3605","1950,1951,1952,1953,2002","60","60,536,553,3601,3602,3603,3604,3605","60,536,553,3601,3602,3603,3604,3605","60,536,553,3601,3602,3603,3604,3605","60,536,553,3601,3602,3603,3604,3605","711,1541","1635","740","60,830,2310","867","1939,1948","265,1606","4042","2959","1267","1573","892","1507","2490","1955,2892","1407","4133","508,915,1942,1943,3049,3880,3881,3882","60,659,691,1890,2874","1603","526","-2046","1174,1573","734","1573","1254,3795","549","60","1118","1573","842","3760","552","3463","878","2721","2094","60,61,62,63,2014,3762","1932","2910","734","534","63","1823","2226","60","1887","1118","549","1932","1271","1573","1020,1615","740,830","3559,3560,3561,3562,3563,3564,3565,3566","1958,1959,3816,3817","1212","549","1794","1858","1860","1298,1361","535","2800","734","1078,1422","1482","691","734","734","734,3032","2412","60,243","60","1118,2187","2881","734","1950,1951,1952,1953,2002","128,543,553,892,1325,2296,2297","128,763","60,128,892,1146,1219","1573,1731,1794","128,521,543,612,701,892","128,892,1647","128,543,553","2391","582,2040","518","63,1827","1958","2421","128,892,1118,1658","558","3837","1794","1794,1857","1573","1901","535","1606","1573","1403","550","265","265","265","60","1861","3077,3078","514","3168","1794","1858","60,1241","1054","558,1921","60,565,1118,2031,2032,2033","60,740,830,2462","60,565,1863,2031,2032,2033","1573","-2046","1595,1596,1597,1598","2398","1959","1950,1951,1952,1953,2002","265","1367,2178","3390,3391","63","1932","992","-264,-2949","1547","1006","60,532,952","1459","2271","597,734","1364","2427","1794","60,1030,1862","521,766","1573","734","1857,1858,1859","818,3155","-2046,4164,4165,4166,4167,4168,4169,4170","2794","1932","2764","771,3442,3444","1573","1230","720","521,547","571","543,548,623","678","2489","1004","3778","492,889","610,762","798","2049","543","1703","-2046,2518","3266","63","547","1361","60,243","1573,2913","2910","526,1958,1959","2496,2497","265,487,1383","610,694","1882","1858","3702","610","259","311,312,313,314,315","492,734,761,1858","1118","712,796","1794","237","1890","734","1864","60,1147,1856","60,701,2549","610","2200","63,1605,1794,1874","734","957,1858","710,1859","243,569","60,1857","60,571,2498","251","1794","60,1118","1864","1118","1864","1794","1932","1118","1794","128,1555","128,543,892,1857","1731","1186","2020","63","1864","771,842,1752","60,597,645,689,740,793,939","1857","1857","842,955,3853","3422,3423,3424","1219,1364,1481","3706,3707,3708,3709,3710","1860","60,492,1856","60,563,1794,2012,2013","60,1794","771,2761","128","565,817,1034,1859,1887","1909","1034","60","622,3578","842","60,611","2736","-2046","3762","60,563,1794,2012,2013","60","793","1573","60,2117","1438","1794","543,1858","256","1794","237,3071","1857","265","1245,3167","842,2523,3105,3106","491,1693","2571","566","3395","60","1858","1887","60,578","3965","265,1958","60,1794","3804,3805,3806,3807","659","650","535,714","243,843","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","2848","632","3836","1066,1067","60,690,752,1857","734","734","60,1573","4035","563","597","734","60","734","734","63,597","597","1073,2288","734","569","3032","1066,1067","2932","734","2732","543","60","2910","597,1794,1859","543","511,845,846","1573","1860","1858","60,1794,3316","553,734,1860,2252","610","771","1858","547","1364","1794","1296","60,1118,2739,3314,3315","60,1071,1072","771","103,1766,2104","1606","229,375","1118","1890","795,905,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,1860","734","622,1118","1859","1231","3002","1857","1118,1794","622,904","543,1118","1364","734,1901","60,962","414","63","1118","1857","323,3497,3498","691","60","734","1528","1566","1573","265","691,734","1148,1856","1573","763","60","60,734,776","1361","1118","1573","741","1859","1118","2306","734","1859,1903","255,416","60,3646","922","3790","63,659","1573","543,763","623,904","1573","643","514","793","1660","771,1656,1685,1705,1728,1756,1757,1758,1759,1760,1761,1762,1763,1764","1082","1573","793","1573","514,1449,2910","750,1306","1858","1958","968","761","60","60,61,62,63,2014","771","761","1066,1067","60","2134","1860","558","543,558,569,570,1857","734","1794,3538,3539,3540,3541,3543","4054","1859","243,1219","2424","740,1216","60,624,2859,2945","1066,1067","574","2233","1573","2160","1858","793","2422","793","718,766","1573","734","3975","1298","610","622","2910","1958,1959","1924,1925","1339","659","1860","1858","60,622,1794","63","772","1959","536,617,918","265","265,882,1958","-264,-2949,2959","237","265","2193","1573","1958,1959","1096","1361,1573","691","1573","1643,1659,1660","1518","2453,2454","60","610","265","695","573","610","63","1573","734","734","1856","1858","1118","563,714,734","237","60","3617","1298","2465","60","558,806,1219,2929","558,1361,1573","60","691","60","734","1950,1951,1952,1953,2002","1860","981,1106,1298,1573,1583,1616,1617,1618,1619,1620","1958","1573","60","558,1298","734","4108,4109","1118","1902","1606","842,1118,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,1871,2530,2531,2532,2533","691,3972","60","1864","265,1377","373,374","103,3957","793","933,1580,1581,1582,1584,1586,1587","237,558,2787","763","734,2605","265","265","1858","565","237","1573","656,706,750,878,1295,2290","798","63,878","60,582,602,647,878,1001,1030,2290,3150,3879","1024,1573","237,1939,2621","1857,1858,1859","1573","-2046,3945,3946,3947,3948,3949,3950,3951,4189,4190","518,1804","931,932","1047","1868","1699,3919","2099","1958,1959","237,4160","237","2293","2490","1718,1751","771,1645,1750","3435","1573","1754","514","1143","3657,3658,3659","2837","1048","63,3028,3029","689,1856","691","676,677,1860","2713","243,521,563,693","243,1590,1621,1622","3250","514","237,2773","1958","1364","1364","1794","1977","558,1389","60,128","128,543,892","1611","60,1794","60,521,622,832,2712","734,3788","63","3744","1573","1958","1573","3974","1652,1924,1925","-2046","536,840","2347","491","243","1213","1934","1538","2973","60","4141","128,237,2520","1583,1624,1625","754","612","1573","2832","1222","1573","74,75,1954","1573","3630","1573","792,881","536","588,707","1857","521","1860","2648","128,892","-2046","60,563,1118,2012,2013","3333","3960,3961","1890","1794","60,128,536","-3313","653","543","1583,3181","1124","243,555,557","951","691","-243,1449","265","1573","1963","1958,1959","833","1794","1794","60,734,2739","1794,2105","60,682,683,684","842","2229","128,543","612","1958,1959","778,779","734","4077","60","582,610","1923","734","511","977","60,532,622,623","3227,3228","1823,1836","511","128","734","771","70","-2949","3006,3007","2545","734","4096","2727","1794","532,2553","3168","1222","1794","1573","1958","2017,2018","1573,2237","1857","610","1047,1656,1706,1708,1756,1757,1758,1759,1760,1761,1762,1763,1764","1722","1794,3538,3539,3540,3541","1875","60","1866,3557,3558","740","1118","1859,2733,2872","771","1743,1744,1745","1030","60","60","1084,1880,1881,2381","62,740","1118","60","60","60","2164","93","3716","763","508","521","60,1606,3278","1794","1573","237","1794","1606","1932","880,1857","60","842","521","2866,2867","1573","543","558,1921,1922","1066,1067","691","476,477","1118","60","2159,2905","60,776","1118","842,1860,1887,2449","962","1573","730,962,1361,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,1881,2986,2987,2988","1794,3547","2009,2010","1926","265","265","1199","1958,1976","265","1958,2259","1459","650,997","316","1412","62","265","2959","103,3997","60,610,714","612,1857","3131,3132","-2046","265","1958","734","60","610","93","243,1588,1589","233","1958","3908","771,1644,1645,1646","60,1656,1705,1756,1757,1758,1759,1760,1761,1762,1763,1764","1364","1364","1364","1326","915","1364","1859","1364","1573","60,61,689,690,691,1859","1364","1364","1573","1364","1794","60","1859","1573","691","2088","543,910","581,619,734","3392","1573","2644","1364","622,1860","1979","3707,3925,3926","60,4089","237,785,786,787","793","418,419","551,3799","265","737","1573","774,830","865","532,622,623","794","2036,2037","1857","734","581,606","1794","581,1232","2747","734","734","734","650","3124","1118,1794","1858","1890","1573","1573,1871","3110,3112,3113","734","880","1573","1222,3696","691","60,63,734,3194","2676","582,1030","237,2621","2877","734","734","734","60","60,2374","734","3033","1932","1794","3968","-61,-775","1364","60","1143","60,1859","1364","691","792","2996","1573","1364","1752,3783,3784,3785,3786,3787","1857","60,740","1573,3370","1528","243","60","623","706,1904,1905","60,536,713,714","581,582,583,584,585,586","734,1689","2194","1745,2864,2865","536,563,622,718,766,868","1958","1958","1904","1285","549","1958,1959","543,1859","1145","1958","518","763","3617","612","1066,1067","1066,1067","1066,1067","1118,2972","734","491,659,734","535,548","63,659","659,734,1573","734","734","692,1823","734","60","549,734","60,63,691,734,1823","740","63","63","734","734","63,1573","60","1573","514,2775","2086","1216,1858","2376,2377,2378","233","1890","959","935,1542,1655,1656,1657","2271","1370","734","1794","2312","1696","714","396,432","-2046","1573","734","1859,2385","1858","830","60,558,1857,1861","830,848","60","691,716","1857","909","265","691","2164","1573","1197,1405","543,544,1863","714","922","2508","1364","691","819","1245","1976","526,1404","393","2292","514","1958,1959","2610","2712","734","2308","226,1752,1958","1573","3020","1856","-2046","265","1858","265","128","60,154,155","243,763","1794","128,543,640","544","543,1858","1857","1857","128,892,2315","265","1219","612,830,1857,3850","1857","60,535","2905","563","1245","60,1794,1826,2034","60","3313","2458","60","60","1212","2943","63","790","1573","1958,1959","1999","1859,3031","63,1859,2358","734,1857","944","691","548,734","237","734","1863","740","1794","1857","2168","771,1794","2631","265","1401","1064","60","265","1858","2923","4145","644,1858","1174,1573","1364","1118,3329","1573","60","622,623,984","771,1656,1721,1756,1757,1758,1759,1760,1761,1762,1763,1764,3547","1857,1858,1859,1860","1573","60","734","103","63","60","597","60,1118,2739,3314,3315","60","1328","1683","1118","3800","1794","60","1118","60","60,1859","60,622,1859","1860","60,1118,2880","1118","1859","1861","60,830,1118,1794","60","1860","543","1858","60,1118,1794","543,1860","-2046","1858","60,2543","1858","60","1013","2338","1958","2452","265","1068","734","3876","518","2440","60,551,2964","1118","734","60","1426,2555","1573","2316","689","734","1068","1222,3696","1857,1858,1859,1860","1860","915","962","3058,3059","60","63","60","1971","63","-2046,3552,3553,4192","734,1924,1925","771","740","265,1965","922,2703,3016,3017,3018,3019","1493","3392","1856","1857,1858,1859,1860","60,3598,3599,3600","1857,1858,1859,1860","3123","1556","631","1573","1573","2429","622","622,734","-243,1449","1860","1190","63,1573","-2046","734","1364","60","63,1902","1464","60","1118","60","687","1364","93,237","98,99,100,101","521","243,1862","771,2023,3982","1573","3005","1510","380,381","2907","1414","60","564,1197","63","60,716","237,1594","3355","558,1921","2036","3617","2347,4123","237","1573","793","265","1958","2253","1573","63","128,588,644,936","2106","518,1958,1959","3907","543","60,553,622,718,766,767,1873","1361","2294","60,1118","128,892,1861,1862","734","3428","734","706,1904,1905","2091","734","622,867","1573","1904,1905,1906","1859","1118","2641","2641","2641,2642","4055","928","1857","60","1382,3956","1631","1020","547,1859,2177","237,1939,2621","-243,1449","60,4151","60,734,776","734","734","734","734","1129","668,669","543,581,898,899","734","760","734","734","605","2863","734","60,548","734,1823","610,734","734","3685","597,734,993","693,798","734,1038","734,1020","623,3620","610,734","734","63,734","734","60,631,714,1261,1262","60,547,1858,1859","60","60","60","1958","60,771,3903","691,771,1857,3903","425","265","745,746,747","734","1573","3644","552,553,645,1118,1794,1856","734","1741","2077","237,2601","617,2509","1958","1118","1958,1959","3617","1280","-2046","691","1858,1891,2468","63,1890","691","1573","265","1339","1752,1958","1932","3485,3486","3210","535","60,3797","1818","1818","650,734","128","702","1862","60","1862","734","1482","2447","-2046","1573","265","1038,1958,1959","1794","265","922,3156","1573","265","128","549","1857,1860","543","543","962","63,722,3535","63,722,1794,3535","265","734","243","-2046","1960","2097","1021,1356","1573","265","1959","720","558","565","1573","265","813,1573","60,532,1881","60","543","740,830","740,830","3114","237","1573","1958,1959","1171","1932","2620","408","514","734","543,1363","1169","63,3889","1573","687","2650,3230","60","1860","793","563","563,691","602,2743","597","1840","734","597","644,2368","734","1118","1558","1118","1197,3393","60,565,1118,1860,2033","63","128,543,622,1861","1861","1959","60,1093,1857","543","543,1859","842","1917,4203","4149","60,610","2840","544","243","1573","3779","1472","1573","643,905","536","3067,3090,3091,-3093","3425","60,3580,3581,3582,4134,4135","1959","60,548","1393","915","265","2316","1859","588","1118","-2046","60,536,610,734","1745","4040","1118,1857","60,1858","2234","1118","521,696","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","60,536,553,631,706,1241,4173","60,1241,3884","60,565,1222,3696","1436","63,722,3535","1794","543,622","1794","1859","543,987","60,734,1118,2358","60","521,622","691,1794,3703,3704,3705","547,569,801","2036","734","1213","1823","1530","771,4081","1573","60","1573","2490","1959","549","1932","265,1805","734","1178","2051,2225","569","3334","701","2229","1159","3833","2744","1958","1573","1343","243","265","678","1093,1564,1565","1093,1564,1565","265","1469","1573","2347","1396","3617","233","1950,1951,1952,1953,2002","3125,3126,3127","1958,1959","1752,1958","2611","602","734","734","4116","4116","1978,3208","1958","2583","-2061","3354","650,685","60","1032","4083","734,1859","1890","404","60","1573","842,2523,3105,3106","1573","734","734","1573","2904","1174","2910","128","1540","806","650","2040","1313","2375","2036,2037","1958","1269,1497","2478","1794","265","771,3328","2305","2188","542","-61,-62,-63,-64,-1795,-2015,-2046,3199,3200,3201,3202,3203,3204,3205,3206,3207","1364","60","1857,1858,1859,1860","60","3396","3056","1364","547","1573","1606,3248","878,2610","60,491,1118,2165","1118,1646,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,1858","63","1079,2230,2310","1573","2501","62,543","1436","521,536,1235","1364","897","1573","1932","60","60","60,1892,1895","1958","1238,1958,1959","490,4137","237","1118","60,563","244","63,691","1861","1861","1858","508,1247,1248","60,103,2035","1118,1860","3662,4142","60","60,989,1359,2515","563,714,734","63","237","3689,3690","578,771,1222,3492,3493,3494","622","3709,3710","1864","1856","1118","1890","1272","1118,1794","3546","3617","771","1921","547,1794,1887","622,792","128","1858","60","1573","491,1436","417","1967","63","1118,1794,1890","622","243","60,689,766","1313","910,2162,2163","4088","1300","2173","60,923","1201","1955","714,2469","1862","734","4183,4184","60,550,3621","128,2177,2834","1939","1573","265","60","2932","771","1958","491","734","1219","612","2169","-264,-2949","1860","1978","265","60","734","2718","1858","60,1573,3554","3567,3568,3569,3697","1958,1959","63","734","1909","610,734","60","734","734,3302","2946","691,2040","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","1001,1078,3073,3150","1856","734,3418,3419,3420,3421","2559","659","734","128,1399","571,692,706,1860","2652","60,3246","734","1066,1067","734,1573","60,1794","1858","3734","1573","60,521,622,1857,1859","1854,1855","1573","2528","830","1859","492","543","22,-61,-1795,-2046","60,3129","1858","2560,2561","1573","62","62","60","2859,2941","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","255","1976","1857,1871","795","1890","1573","690,830,1861","60,73","1069","60,1794","1573","1566","1573","1857","1860","1890","830,1857","819,1070","689,2310","2508","1123","1859","1840","521,671,672","1859","1859","1840","60,73","60,73","1859","60,1794,3316","734","962","3492","734","60,1794","60","265","60,73","3752","571,1118","1118","60,576,1858","1794,1858","535","60,73","734","1573","624","148,1859,2016,2017,2018","1459,1752","565","1020,1615","1025","-61,-62,-63,-64,-2015,-2046","2077","1573","60","1958,1959","2316","60,73","60","1958","1890","265","1959,1969","771,1656,1685,1705,1728,1756,1757,1758,1759,1760,1761,1762,1763,1764","916","830,1222,3696","761","766,848,888,1216,1390,1818,1856","1573","491","3334","610,640,706,734","1794","535,543,582,598","1182","1932","647,2393,2696","1932","1573","1573","793","962","1958","3883","1794","63,1821","62","1858","60,3980","1858","1794","1573","1118","771","691","763","1573","518","63","60","60,565,2031,2033","1578,1579,1580","734","1066,1067","2769","2919","2682","3238","565","691","3184","771","1583,1624,1625","558,2596","1917,4203","497","1978","243,2011","128,955","2215","1958,1959","3753","63","1857","1958","128,1291","1573","2104,2244,2245,2246,2247,2248,2249","1573","1928","1950,1951,1952,1953,2002","1573","60,622,3462","1939","265","265","2910","1573","63","650,694","514","237,2621","2792","1573","1573","2621","1857","1176","1507","3053","597","793","1364","734","128,892","2959","734","60","1958","3172","521,-2056,2056","1529","935,1542,1655,1656,1657","60,128,734,1857","558,3628","933","2397","3651","2876","1976","514","508,1247,1248","734","774,1707,1794,3649","1860","1958,1972","691","2285","1361","3524","695","2318","1794","771","3724","1573","1885","1958,1959","1573","1364","1794","830,1857","1573","962","549","3048","912","60","60,1794,3316","60,1794,3316","60,1794,3316","1573","1958","1364","492,889","1958,1959","3570","1001","996,997","798","602,647,1001,3879","1222,3696","962,1923","1605","1245","1573","60,1222,3696","1794","1958,1972","2267","2550","771","1003","597","526","3271,3272","3617","-61,-1223,-1795,-2046,-3697","1481,4078,4079","1958,1959","1958,1972","3234","104,105","1856","1823","678","1932","1107","2237","771","734","678","1573","1248","582,610","-2046","1573","1399,1604","612,903","237,1298","237,1939,2621","2172","1681","1118","491","1118,1119","4132","2214,2215","60,128,892,1219,1860","1222,3696","2342","60","128,892","1573","63","60","1364","1573","734","265","1118","1459","1406","63,610","4148","543,622,1047","1365","1118","1020,1615","1047,1716,1717,1718","63","610","521","1958,1959","233","1958,1959","1976","3152","707,708","659","265","622,644,766","1111","597,610,734","773,774,2242","610","597","3074","734","1573","60,1859,2541","597,734","563,714,734","1932","1858","1118","754","237","60,1861","60","2420","1099","734","60,563,2012,2013","1020","733,734,1448","514,2647","3024","792,962,1249,1250,3440","1573","622","3333","1696","1222,3696","60","734","1573","60,563,1118,2012,2013","435","4181","128,962,1120","1573,2550","1860","3176,3177","755","1638","1573","1861","734","1573","492,889","2366","771,2039","2114","1254,3795","4112","1573","1118","4087","300,301,302","734","60,2703,2704","734","696","734","1118","553","255","1573","518,1325","528","528","528","528","1958,1959","60","128","565","521,543,734,892","2903","1958","1643,1659,1660","1573","1020","-61,-62,-63,-64,-2015,-2046","269","1361","1597,1599,1600,1601","1958,1972","60","543,610","63","1858","2316","740,2964","2766","659","265","543,798","1573","1836","1704","1858","60,1794","551","60","1745","128,543,892","1800,2051,2052","1857","60,2048,2049,2050","243,3185,3186,3187,3188,3189","1860","60","1860","1859","1573","734","1794","1861","265,1383","237","2709,3516","1822","1859","1634,2471,2472,2473","255","1573","578","60","3321","1118","619,1118","1559,1573,1654","912","237","549","1118","60","981,2729","2804","237","265","610","1818","734","771,1586","1857","243","492,1520","1794","691","514","549","842","543,1859","804,1160","522","237,1938,1939,2621","1573,1605,2880","2009,2010","1418,1419","1858","1084","912","1651","549","1573","734,1306","734,2041","622,734","4133","1364","1917","63,734","687","2078","2077","1958","2158","771,3324","734","917","2184,2185","1084","2812","1573","237","1794,3538,3539,3540,3541","1364","1859","60,532,1860","1364","1364","691","563,714,734","1364","610,1312","610","1364","1245,3190","1573","771,3709,3710","734","2310","1364","255,3756","558","696","237","558,3001","1573","691","1131","650","734","1573","1573","687,1958,1959","-2046","384","1798","1118","1118","1859","1859,1864","1857","2281","2443","60","2859","2585","63,650,1818,3595","734","63","582,731","734","2678","2309","734","1858","1597,1599,1600,1601","60,73","716,734,1187","734","1544,1557","1731","1573","470","2761","1960","237,1325","734","-61,-775","1966,1970,2632","1890","2917","1573","3782","548","734","128,543,1028,1029","1818","1365","1573","2553","1222","1405","1507","1783,3240","70,71","581,582,583,584,585,586","706,1904,1905","492,536","734","706,1904,1905","614,615","1858","1472","535,571,610","612","2064,2065","734","1932","2304","546","60","733","558,1573,3217","692,2852,2853","1808","514","612","2553","3534","1955","3142","1264","1573","233","563,2504","734","1823","60,61,62,63,2014","63,691","60","740","63,691","3762","734","734","740","60","60","734","60","734","63,569,597,691,716,1540,1818","60","1932","610","1006","60,73","255,842,3532","1174,1573","543,1118,1858,2993","2129","2910","3773,3774","1932","1291","734","265","2959","60","3762","734","1006","2610","1859,2385","1573,1916","-2046","243,617,771,1436","626,848,1084,2177","2508","1859,2385","1573","563,714,734","773","521,1857","1334","1118,1859","1932","612","1166","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,2533","2771","1823","265","521,536,1856","1245","1881","1118","622","788,2362,2363,2364","1106","265","733","63,734","1573","763,1622","691","508,1247,1248","543,650,1852","597,647,2393","734,1826,3572,3573","1573","842,2523,3105,3106","1958","1118","734","4015,4016,4017","2209","-2046","128","1459","128,543,1861","532,689","436,437","1234","265","243,617,771,1436,1646,1678,1679","60,582,734","3851","3851","1958","1653","2611,3502,3503","1118,1794","2234","1794","63,1794,1890","60,1826,2034","63","60,706,734,1475,1476,1823","828","657,658,659","1818","842","543","1602","734","734,1857","771,3976,3977","659,1890","2714","63","937","1179,1861","60,63","2500","63,1859,2358","1857","60,548","643,1078","1667","1858","691,1859","734","1514","734,1436","597","1583,1624,1625,1626,1627,1628,1629","526","63","1857","1146","518","2675","511","610","622","2052","514","1887,1917","613","1118","60,981,2028","734","237,262,1734","3010","1573","734","795,831,1857","543,1857","2910","939","710,1118","1573","1958,1959","518","1436","734","536","1573","2030","734","280,281,3691,4139","255,1436,1823","1955","1573","622,733","1118,1890","563","691","691","1494","243","60,1859","265","521","1858","755","2052,2444","734","734","1573","1114","1858","-243,1449","622","771,3513","63","1858","1794","60","60","1794","1890","1794,1890","1857","62","622,740,1858","1879","60,1118","491,1860","563,714,734","237,1939,2621","563,714","763,867,930","1858","734","958","558","610,734","1573","1364","3105","1794","1171","1573","60","1548","563,734","763","4128,4129","563","1361","1566","60,1890","368,369","60","1958,1972","2058","491,4053","624","492","2578","3367,3368,3369","588,1152","1794,1858","1222","1573","265","1976","707","1573","2898","1364","1883","1932","1364","60,597","4029","733","1573","622","622,734","1118","995","60,1794","734","740","558","734","734","63","2358,2813","1364","1958,1972","1364","265","3075","858","60,73","563","1976","60,73","2181,2182,2183,4162","1459","1909","2525","4178","128,543,1033","4006","722","563,714,734","962,2478,3440","734,939,2344,2730","1573","265","1902","-2949","734","1173","1857,1858,1859","1958","2162,3225,3226","1058,1322","734","514","60","1163","1573","1003","1857","1822","847","1932","4185","60,548","3617","1922","2959","1352","558,1921,3029","766","60","3617","60","1573","1958","571","4021","543,1198","691","691","1794","1216","617,767,1441,1442,1443","765,1873","518,1228","4206","2167","734","1960","1890","1204","2971","2684,2685","492,543,571,582,1823","2826","265","1066,1067","1823","691","532","1507","1364","1573","265","243","3991","2795","3257,3258","543,1859","2020","2910","265","60,563,2012,2013","1262,1298,2824","543,1198","1573","1573","1860","714","-264,-2949","1212","246","2959","3318","1573","1854","610,734","734","734","734","1573","1339","543,1198","60,776","1823","1066,1067","535,543,734","1815","695,697","543,610","1245,3029","543","734,3821,3822","605","734","610,798","492,889","691","543,650,1852,2443","734","543,650,1852,2443","581","2545","734","1422","734","60,548","734","610","734","1118","128,558,1146,1573,1602","93","3606,3607,3608,3609","1573","1955","1573","3927","-2046","1350","518,1958,1959","265","1265","734","458","2742","1923","3359","543","536,1857","60","1857,1858","-2046","2959","2196","1511","491","70,71","2672","3407","1573","771","1958,1959","1958,1959","2620","2042","1573","622","1270","1972","1573","1511,2933,2934,3039","1573","265","532,543,734","740,984,3735,3736,3737,3738,3739,3740,3741","691","60,1794","1862","3146","3341","1573","939","549","535","1298","1364","1507","1998","1858","1065","1978","1213","265","1958","265","962","734","637","3105","1959","1959","3373","2609","1020,1958,1959,2979,2980,2981","2221,2222","1573,1696","60","1014","1012","1958","3617","3461","1255","1421","622","1313","255,842,3665,3666,3667,3668,3669,3670","3236","1860","734","2554","734","1339","60,734","734","1364","2631","1573","60","696","691","1958,1959","597","935,1542,1655,1656,1657","1573","548,582,694","1578,1579,1580","543","543,1859","734","755","1573","1959","60,3603","610,1339","2358","3487","4188","1364","962,1469,2849,2911","1084","60","1958,1972","771","60,622,1856","2550,2773,3219,3220,3221,3222","647,2393","643,905","60,1858","696","1573","3171","265","1573","1573","1958,1959","60","597","826","237,558,2880,2881,3632","237,262,514,558,1132,2878,2879,3632","1859,2553","1959","771","2547","1859,3959","755","3617","508,1247,1248","1573","60,3885","63,1890","1856","1858","521,565,1218,1219,1220,1221,1794","63","60","60,565,1118,1794,1863,2031,2032,2033","721,722,740","1794","4073,4074","1958","1823","1521","548,694,1818","543","558,1652,1924,2569,2598","622","60,61,62,63,2014","1958,1959","2635,2636,2637,2638","60","514","255","740","1503,1504","959","1118,1794","1325","518","1573","1298","691,734,830","4111","1958,1959","1583,1730,2860","1860","1858","1857","932","1132,1133,1134","60,565,1794,1863,2031,2033","1857,1858,1859","1573","1552","1573","2170","1360","935,1542,1655,1656,1657","1573","265","1573","1369","1174,1573","60","2910","1066,1067","610","843","1251","2069","1932","60","558","1093,1564,1565","771,3427","1093,1564,1565","1573","1573","691","1963","1573","60,1794","60,1167,1168","237,1938,1939,2621","103,4056","1155","1859,2385","1857","128,771,892,1647,1648","233,332,333","60","3862","1573","549","2347","2508","1939","1494","1094","943","265","4013","2572","3899,3900","3051","-2046","734","343,344","1066,1067","349,350,351","2036,2037","60,532,571,622,623","1859,2385","237,2621","521,547,1369","734","734","63","4126,4127","1915","464","514","734","543,548","734","734","581,966","2859","714","761","543,563,623","60,1056,2021","622","2203","60,536,643,1859,1871","2910","1909","2073","265","3916","1118","102,103","4106","543","70,71","1473","72","549","4032","3332","734,2391","1573","734","912","1958","237","60,1118,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,1794","63","1064","1858","1858","4023","128,1551","1118,1794","1856","518,1932,1933","734","1573","265","1364","1573","3505","1364","1573","571,1858","1494","1573","1858,2399","740","2545","734","3514,3515","3706,3707,3708,3709,3710","1860","1890,3711","2739","1118","1597,1599,1600,1601","597,650","1573","734","1573","2074","701,1553,1554","62","565,817","2149","-611","60,4030","2524","2116","1958","1858","492,543,602,705","2910","1118","563,714","691,1854","547","1794","1430","734","719","60","1958","985","1559,1573,1654","1958,1959","-2046","3664","1036","1494","1958,1959","265","265,1955,1958,1975,3299","-2046","237","722","4002,4003,4004","912","265","60","772","610,734,872","922,1084,2870,2871","1752","4102","1958,1959","1818,3483","734,1818","734","734","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","4199,4200","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","2964","656,734","548","60,734","60,3246","1339","622","597","563,714,734","63","60,582,734","60,548,750","60,548","1510","734","536","2619","1573","1840","605","535,650","1859","2720","656","734","1696","582","3128","535,1840,1850","60","521,543","2048","861,862","1860","60","1860","359,360,2435,2436,2437","2665,2666","2666,2679","3492","1860","1858","1860","830,2371","1857","597,1858","1118","1667","1859","1859","60,61,62,63,2014","1118","492,889","1940","691","1573","113,774","558","734","243,1025","1573","1857","1573","771","60,1118","1958,1959","734","60","1118","1222,3696","60,243,612,1245","60","60,1118","262,1734","60","1573","-264,2959","265","265","1364","889","60,1118,2031,2033","558,1921","60,565,1794,2031,2033","3983,3984,3985,3986,3987,3988","1436","1573","3317","1641","1573","1573","883","521","1361","2260","2525","793","2719","650,694,1321","1118","549,734","558","60","558","935","771,1794","543","1794,3538,3539,3540,3541","734","63","63","1857","1794,3538,3539,3540,3541","1794,3538,3539,3540,3541","60","3543","60,61,62,63,2014","1573","734","1573","1811","4194","63","-2046","2482,2774","691","265","1245","514","1652","60,1857","237,243","610","1955","2644","2224","1573","1289,2676","3719","1118","582","548,734","63,262,734,842,2485,2486,2487,2488","3698","492,889","1573","265","567","1098","1573","1508","806","2087","526","1606,4012","265","1958","1960","3231","2850,2851","265","1958,1959","1958,1959","1547","2723","1932","1857","1573","582","597","597","2331","1573","610,734","60","636","2335,2336","1573","518","265","1958,1959","1284","2143,3672,3673","1958,1959","1573","1118","128,237,962,2936","1573","1573","1573","-2046","514","734","1213","1025","1573","1245","1118","1857","582","734,1298","549","734,1573","2861","2859","2193","3372","1469","2255,2256","1831","1831","1573","1887","1118,1887","1958","1958","734","549","734","1437","1818,2219","1555","998,999","996,997","60,582,878,1030,2290","996,998","2132,2133","1932","1222,3696","265","1414","2049","1361,1573","1955","1858","63,734","227,228","3056","508","1102","1573","4179","2529","1573","1918,3464","2426","1298","711","711,1020","711,1219,1606","1573","1932","1573","1573","237,1084","1958,1968","1858","2402,2403","771,3920","1974","1118","3449","237","3330","3824,3825","1573","233","60,830,1105,1871","3762","771","1436","492,656,1320,1854,2123,2124,2125","535,610,1840","2602","2691","1573","788","1573","521,849,1872","128,543,892,1107,1330","1118","2631","2910","511","558","1235","564","1339","3013","1958,1959","1573","1857,2466","543,1859","734","800","1339","1573","734,3789","3791","2859","1245","922,1580,1582,1585,1586,1664","1070,1573","3374,3375","1958,1959","728","1924,1925","4041","1958,1959","60,1794","547,1118,1220,2791","872","932","1958","1436","521","3345","1656,1697,1698,1699,1756,1757,1758,1759,1760,1761,1762,1763,1764","1958","1364","1923","63,691","1859","265","734","258","1950,1951,1952,1953,2002","518","63,734,2662,2663","1573","912","1932","1222","63","734","610,1823","1752","1186","1976","1958,1959","60","1573","775,878","1573","1861","571,904","3801","643","1222","237","962,1910,2654,2655,2656","60,704","2943","60,563,1794,2012,2013","2287","1794","734","1573","60,1118","60,1463,1464","3338,3339","1573","60,962,1436,1794","1222","1132,1133","691","62,912,1794","1606","1573","60,987","903","265","1958,1972","60","553","543","558,1402","1573","1958","1125","1794","1859","60","1118","60","771,2036","740","1573","1364","1677","128,830","492,889","1573","2671","611","265","734","1573","492,1843","582","1573","528,531","1958,1959","1357","1958,1959","265","1958,1959","622,760","265","1374,1375","771","60","612","1254,3795","1573","60,740","563","60,536,707,1724","2910","696","60,2738,2739,3314,3315","103","1864","1978","1859","60","734","1794","-2949","1573","1573","103","558,2381,2653","2593,2594","-264","612","1339","565,1606","1245","60","1118","2131","1573","1573","1465","1507","376,379","1958","2895","-264,-2949,2959","1573","2650,2651","3158,3159","1823","1573","1573","543,1859","3792","1494,2507","569,734,1219","647,2393,2696","734,3430","2558","610","734","582","565,1222","237,1818","1118","1794","1066,1067","1066,1067","1656,1672,1673,1674,1756,1757,1758,1759,1760,1761,1762,1763,1764","691","60","60,581,631,1307,1308","265","612","265","1794,2306","1932","1344,1345","517,1269","895","2938","2009,2010","2009,2010","1958,1959","543,1859","1559,1654,1730","958","1118","1053","734","610,734","60","1085","2077","265","1324","696","1219","60,610","237,1921","265","734","1573","1222,3696","963","651","1025","237","1690","1364","60,622,692","1858","1858","1364","60","526,1958,1959","1459","1890","1932","1364","622","532,536,563,617,835,836,1818","788","734","734","339","763","2395","3979","1359,1958","1196","-264,-2949","1364","785,786,787","1364","610","1963","3467","128","1426","1118,1859","265","1958,1959","734","1859,2589","1857","1861","1864","734","518","1339","543","1573","2859","734","3978","3856","60,2922","3287","63,3064","659,691","734","1963","1845","1573","536,1859","3506","265","1118,2017,2018","288,426,463","558,1433","1932","1858","1573","1573","1753","543","563,659,1532","1118","60","1573","2339,4059,4060","734","1859","734","734","60,1796,1797","1573","734","761","237,1938,1939,2621","492,889","734","492,889","782","884","1118,1890","1932","2265","744","1481","345,346,347","549","914","878","1118","492,889","873,874,875","1573","265","1507","60,1349","1349","714","706,1904,1905","580,581,582,583,584,585,586","3829","3057","526,1958,1959","1575","60,1860","558,3224","827","-2046,2770","1118,1794","-2046","1197,1269,1528","1020,3892,3893,3894","430","1688,2843","103,3861,3862,3863","2676","544,962","1573","1573","1118,1573","1219","128,892","1066,1067","691,734","734","771","60,1892,1895","734","734,2275","740","734","63,4045","734,2386","734,1901","734","740","1823","550,1219","3128","768","582","582","-2046","1544","514","650","1573","1174,1573","3999","2234","1560,1561,-1563,1563","1967","1858","617","2009,2010","582","508","2910","3901,3902","1573","2350","1573","1573","1436","2135","243,550","774","60,1168","1245,2588","1927","1958,1972","1573","597,691","1094","793","1573","1958,1959","60","1932","610","734","2508","-264,1365,-2949","1958,1959","939","1573","1573","1079,1300","-2949","1364","-2949","1857","1573","1958","691","1958,1959","2384","1339","1573","912","1097","1573","3399","2577","1507","1507","691","265","571,581","1408","734","4103","1870","1794","1859,1917","1118","128","128","128","1003,1045","3674","2289","1192","1892,1893,1894,1895","1436","237,1667","2539","771","1061","1958,1959","60,1573,1796,1797","1794","60,582","553","3850","1958","128","763","1078","60","1328","1364","1364","1525","3346","734","1858","1078,2701","610","1309","12,22,479,480,481,482,483,484,485","1505","536","842,4080","1298","1860","1219","582,694","60","734","237,1939,2621","734","265","548,734,2405","691,4069","60,63","2782","1924,1925","734","60,797","736,1280","691","1359","3830","543","60,610,626,627","1573","1573","691,771","691","1583,1585","2083","-2046","3915,3963","1573,1921","265","237","734","265","3500","60,2029","60","60","1146","533","842","4146","1003","1239","831","1337","237","766","912","1802","265","3157","265","265","1958,1959","558","1961","60,237","549,1857","1794,3538,3539,3540,3541","1132,1133,1134","1118","1118","-2046","2030","60","2121,2122","2332","2180","60,2717","60,2717","243,60","60","60","60","3235","578,1118","2615,2616","544","1858","1177","1825","1365","1958,1959","939","1507","1154","255","582","734","771","265","1573","1858","1573","265,1976","265","265","1858","526","543","265,925","771,1832,3525,3526","262,265,541","1573","1857,2409,2756","1858","543,1859","1118,1858","1066,1067","1857","1118,1858","2544","532","553,565,1118","734","1573","1020","3838","1118","543,1859","265","1958,1959","1958,1959","1958","1857,1858,1859","1118","1245","1958","1573","1958","1540","1239","701,1553,1554","60,63,1794","3173","734","1860","3995,3996","610","1513","610","2483","60,63","942","407","2631","962,1857","3781","1897,1898,1899,1900","2910","60","1958","514,1449","3194","2306","285","265","320","2692","1583","1932","1932","491","550,2251","1245","771,2082","3149","547,1118,1887","1573","3842","60,659,691,1890,2874","60,2874","1573","63,659,691,1573","60,565,1118,1871,2031,2033","1573","1020","265","915","2234","1958","1857","63","1858","1794","734","1339","605","492,610","1364","63","60,61,62,63,2014","4036","1573","1963","1364","1932","1573","691","249,250","1794","2191","890","623,904,2176","1932","1450,1451","1955","3664","265","60","103,4008,4009,4010,4011","-2046","1857","734","1958","226,1752,1958","1364","1364","1020","-2046","1507","532,2314","2242","60,2314","1858","63,659,691","691,962,1828,2888,2889","1573","1573","1507","230","691","543,1859","60","1929","265","2799","597","766,902","62","766","1857","1862","60,553","1862","2127","-2046,4136","597","1465","60","793","536","581","3840","1667","-2046","60,1030,1862","521,536,867,937,938","550","514","2115","4031","3111","2502","60","60","1258,1259","612","237,2621","1573","2308","1023","1859","63,798,1854","734","734,784","1818","1823","734","543","582","650,734","543,650,1852","1818","734","734","734","543,650,1852","1339","656","543","610","2443","543,650,1852","492,889","581,1845,1846","597,623,650,703","563,714,734","492,889","60,532","60,532","1339","63,771","582","563,714,734","1573","790","734","60,558,896","1955","1860","1794","1794","265","60,2119","2036,2037","3891","678","1573","535","1573","1227","3141","1126","597,734","60","1057","87,88,89,90,91,92","734","1578,1579,1580","1219","2218","610","-2046","1573","1573","3614,3615","1860","535","1958,1959","3105","-2046","265","1932","659","1613,2857,2858","1066,1067","3530","1862","2234","3675","793","1958,1972","1573","3128","60,717,718,1860","2721","910","622","60,819","1214,2017,2018","734","1958,1972","1573","243","1959","3210","597,2603","1959","60,610","63,1794,3535,3701","734","2802,3398","962","255","558","3191","734","291","543,1859","128,1636","734","610","63","60","734","610","3335","610","740","243","548,694,1241","376,377,378,379","612","1202","1857","691","128","1857","1958,1959","128","1860","1573,2612,2613","3409,3410","3121","128","2459,2460,2461","558,771","60","543,1859","1864","1959","558","3759","1959","237","691","1573","1020","622","1859","1361","1958","392","60","60","1959","734","841","1959","3857","1959","2631","1346","3340","1859","597","597","-243,1449","771","547","565","1955","1020,1615","60","508,1247,1248","1959","1959","60,1859","2316","1860","521","1932","3993,3994","1959","1573","734","4204","60,3885","734","763","578,1794,3676,3677","60,112,113,114,115","1118","842,935,1794","1118","2139,2140","63","60,571,1858","1794","578","60,63,4000","60,62,1099,1118,2985","-243,1449","-2046","582","283","547","492,521,623,835,887,888","934","1118","622","558,896,929","1959","2844,2845","962","1573","1573","610","734","1425","3551","63,691","2203","3835,4018","1858","1859","60,565,1118,2031,2033","1573","720,822,1174,1197,1642,1643","60,1796,1797","1220","1573","1370","237","518,1958,1959","1860","1365","1573","550","1573","3102","2761","1043","2977","3470","1507","2229","2079","1364","1932","60","1519,1958","1932","808,809,1858,1859","1456","1958","1958","1950,1951,1952,1953,2002","491","237,2621","237,2621","1702","518","1978","2776","128","734","1958","386","932","1794","60","1478","535,734,1237","1547","734","3378,3379,3380,3381,3382,3383,3384,3385,3386","771,3441,3444","1958,1959","571","265","563,904,905","103,1091,1600,1656,1735,1736,1737,1738,1739,1740,1756,1757,1758,1759,1760,1761,1762,1763,1764","771","720","492,889","1245","1479","60,1056,2021","822","4093","3682","691","1816","1958","1364","1364","962","1958","-2046","1958","1573","492,889","60","1171,3146","1100","1858","1890","1573","1830","761","60,4084,4085","1528","734","-2046","-264","1794","1313","60","2582","1573","1507","1364","1364","1959","3252,3253,3254,3255,3256","265","265","1605,1874","128,1605,1608,1610,1611,1612,1613,1614","60","1858","734","1364","1364","1469","63,1573","2484","734","2503","771,1366","582","60,1118,1892,1895","340","1118","1794,1890","1859","1868","790","1364","1066,1067","60,582","63","1222,3696","733","237","734","1573","1573","1862","1097","2963","1573","514","514","1958,1959","734,1858","543","2423","647,1001,1078,3150","771,1817","1118","60,521,565,645,646,1794,1823,1890","543","3000","1794","1978","1961","60","871","60","734","2175","3216","1963","610","-2046","1352","1573","2354","2838","1364","265","550","1857","1887","1958","571,962,1858","60","1222","424,1939","491","265","1364","3610,3611,3612,3613","2882","799","1993","63,1818","734","734,1219","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","3252,3253,3254,3255,3256","753","1118","60,521,536,867","1118","734","569","492,543,564,1103,1298,1299","60","734","63","1066,1067","60,548","1066,1067","535","1794,2821","265","60","1358","1573,1924,1925","1892,1894","1118","60","60,1860","1286","1066,1067","1573","535,650,734,1840","60,734","1860","1858","3748,3749","1573","1118","1958,1959","544","907,908","3549","1701","582","1794","2665,2666","2666,2679","771,2564","1857","1890","1859","60","1858","830","819,1118,1868","1573","60","597,1840","60,1118,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,2533,2537,2538","1364","1860","1468","1860","1573","1573","2540","1857","610","148,1214,2016,2017,2018","610","610","1414","1573","60,128,892","492,889","492,889","962","734","1222,3696","1080","1840","1573","734","1857","1858","962","1958","563","2476,2477","1406","581,760,2859","1020","734","696,734,1078","622,867","1507","1352","1039","1573","2164,2232","1794,3538,3539,3540,3541","237","1860","571","491,1752,3650","1859","1856","3629","563","1573","771,1644,1645,1646","1025","2478","734","1745","1924,1925","549","1573","558,1580,1630,1631,1632,1633","847","597","1858","237,492,558,2590,2591","1573","734","1958","1364","2959","1343","103","733","1573","1958,1972","237","1857","550,1052","734","1573","1573","535,693,734","1573","1066,1067","93,3362","4044","548","1573","511","1365","804","1573","265","558,2597","544","1262,1519,1573,1576,1583,2803","1020,1615","1573","734,2373","1752","1841","1343","265","734","734","550","521","582","3531,3647,3648","626,1186","1573","1573","1222,3696","2859","1066,1067","1573","2614","237,558,2787","3617","1958","1958","734","548,582","60,1794,3316","60,1794,3316","60,1794,3316","60,1794,3316","60,1794,3316","60,1794,3316","2631","264","1085","226,1752,1958","878","981,1854","598","581","-2046","237,238","514","1174","1507","82,83,84,85","775","1573","734,1078","3008,3009","1507","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,2126","1573","1573","1573","1883,4073,4074","62,711,1573,3247","1507","-2046","1932","553,734,767,2404","3449","60,622","1573,2550","1860","922,2947","60,1113","1859","617","-61,-62,-63,-64,-1795,-2015,-2037,-2038,-2046,-2120","1573","60,1106,1871","550","1573","1932","3640,3641","734","1980","643","3617","1020","265","60","957,2749","3336","1225","60","830","1976","3466","819,1222,3696","3416","875","1573","1794","1222,3696","1958,1959","543,2623,2624","2992","1483","3003","1219","1573","243","60,1001,1002","2766","734","-833","2393","1647","1932","1932","932","1932","851","1204","3351","2631","60","738,2868,2869","116,117,118,2299,3194,3452,3453,3454,3455,3456,3457,3458,3459,3460","3392","932","2820","2820","1794","1794","1810","571,1209","2158","707","4175","1542,1580,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","740","793","265","558","1118","734","2914,2915","1573","1958,1972","822,3681","1958","1321","915","492,889","492,889","1917","2631","880,1857","1573","60,720","549","1924,1925","1079","1857","1573","1958","549","1364","265","1860","2273","1583","842,1146","3795","962","543","553","1958","982","3905","2394","819,1118,1871,2394","1981","1091,1600,3040,3041,3042,3043,3044,3045,3046","60,1056,2021","1364","1573","60,1796,1797","915","550","4113","2304","691","624","518","3397","912","553","553,819","1573","1932","1298","549","3161","60,2712","1431,1432,1857","734","1118","1573","243","1958","1858","1859","508,1247,1248","2257","962","563,714,734","1118","3801","734","1369","1364","610,734","265","4098","1573","60,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","3533","1242","1668","771","1857","60,61,62,63,2014","734,1859","60","1174,1573,1634","1146,1924,1925,1926","2357","265","734,2373","734","1573","550,1287","1958,1959","1560,1561,-1563,1563","1573","565","60,128,734,912,1399,1682","1118","1573","1559,1654,1730","265","582","809","3891","492,889","1245","962,3440","1573,3118","2694","543,1859","2686","1573","913","3164","3114","610","70,71","734","626,1066,1067","775,3073","793","491","1958,1959","610,1844","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","947","947","915","771","1958,1959","734","734,822,3217,3715","734","915","2432","622,1420,1794","1958,1959","94,3508,3509","1507","1573","237,2753,2754","2910","-2046","60,565,1859,2031,2033","1573","558,1580,1630,1631,1632,1633","1222,3696","1222,3696","2916","1364","771,3547","1364","550","1364","904","1978","3728","60,830","1361","2508","63","1364","1364","543","1364","597","1364","597","1364","1020","610","536,563,835","617","3192","935,1542,1655,1656,1657","542","1005","1669,1670,1671","1573","582","1544,1557","1857","1020","691","2910","610","1573","265","980","1573","1857","1859","2839","60","492,889","1015","1547","734","734","3064","691,734","734","734","734","734","650","582,734,2040,2367","734","734","650,734,2702","1932","508,1247,1248","612,1540","1858","1794,1859,3538,3539,3540,3541","734,1856,1859,1868","60,2649","492,889","1118","1007","1575","-264","3164","2442","734","3556","1932","1573","569","-2046","1573","774,1691","1857","558,1528,1696,2716","558","243","549","734","1050,1349","1963","237","1932","710,711","1955,1964","60","1573","1573","888","3795","2546","915","1339","771,2856","60,1794","691","1783","1197","806,1118,1573,1819","1573","1364","1932","1370","2242","1573","1573","544","647,876,2280,2281,2282","60,1056,2021","1361","734","60","734","691","650,734","734","60,3049,3050","1857,1858,1859","872,1073,1103","622","565,1794","558,691,1118,1660,1794,1886,1910,2753,3275,3276,3277","617","1528","60","659","610","691","1222","60","714","549","582","1573","1118,3342","1859,2385","128,1459,1583","265","544","1528,2381","1573","912","60","63","1446","2298","1421","1573,1836","1573","1958","1573","793","1254,3795","237","1507","60,61,62,63","1245","1932","226,1752,1958","734","237","1573","508,1247,1248","1932","734","265","571,581","1414","233","126,127,1371,1372","60,532,544,571,645,950","549","1548","243","63","1298,2339","582","438,439","771","1857","2295","60,1366,1826,1890,2034","2627","1958,1959","265","265","982,1273","581","2621","1573","93,1983,1984,1985,1986,1987,1988,1989,1990,1991,1992,3273,3274","265","1908","1857","691","1858","691","691","691","1118","691","60,691","1859","771","1887,1888","734","1932","1523","690","265","1573","60","1174,1580,1730","1244","565","795","543,1859","795","265","521,1818","265","1958","265","1573","60,2030","1507","2478","543,650,1852,2443","2042","237,2171","1573","2937","508,1247,1248","795","734","1573","962","1507","1606","508","563","1066,1067","1932","4070","2910","1890","1857,1858,1859,1860","1960","4110","2850,2851","1955,1958","3762","543,1859","60,1794","60,237,1112,3071","1118","1799","1891","771,1794,2262","714,904","1573","1121","510","1573","1958,1959","1958,1972","1573","521","734","1976","1573","1958,1959","3112","237","734,1306,2506","582","2355","582,2392","128","1573","1857","691","2921","1932","-243,1449","1364","61,1214,1859,2015","1856","1733","1573","3014","2321","1117","1932","265","1573","1932","1932","2752","734","1573","3507","1958,1972","1573","1573","60","551,679","1364","1573","60","60","3800","1507","1573","60,691,2107","270,2780,2781","622","-243,1449","548,694","492","1348","852","514","1058,1528","558,1921","610","932","4103","2905","1858","1883","3309","1794","734","1573","935,3627","518","549","610","581,699,700,701","932","1364","2162,3225,3226","1908","734","1958,1959","793","1573","60,548","60,535,610,626,643","1573","691,3793","1950,1951,1952,1953,2002","771,3223","3102","694","1932","1858","3827","60,1442","1858","63","492,607,624,734","492,607,624","734","3831","1950,1951,1952,1953,2002","1573","2618","1003","1573,2177","1958,1973","60,581","252,2264","3356","1958","1858","1364","1364","1364","1573","1257","680,681","612","1084","1801","60,1866","61,1214,1859,2015,2017,2018","1385","60","2017,2018","60","61,148,1214,2015,2016,2017,2018","643","2093","-243,1449","3144,3145","1008","734","1339","581,607,609,610","793,1926","2554","3726","1298,1573","734,1001","691,962,2888","543,650,1852","581","543,650,1852","543,650,1852","581,1845,1846","734","734","543,581,734","543,650,1852","734","543,650,1852,2443","60,734","734","654","734","563","2368","1573","1573","1222","-2046","1573","237,2629","915","1573","60,2036","3614","4026","1573","412,413","3347","338","660,661,662,663,664,665,666","660,661,662,663,664,665,666","622","1858","1858","1668,4049","734","1857","1361,1573","548,582,694","1958,1959","518","3128","1118,1573","1958,1972","1459","962","558,1528","1890","610","535,581,623,640,641,642,643","3481,3482","1958","932","734","1222","740,984,3741","734","643","1507","1958","3209","759","265","1794","1573","1507","2316","60","2779","1364","2854","1958,1959","734","1364","2490","1573","2451","3348","60,63","2036","63,722,3535","1857,1858,1859,1860","915","1707","3011","734","3072","62,691,771,1794,3745","1958","912","915","932","237,1921","1978","60,622","60","1573","3025","237,1939,2621","1573","558","919","1958,1972","806","60","1573","915","1118","1118","1118","514,2910","734","734,1862","60","2040","1001,1078","2355","563","492,889","734","734","60,734,1823,2994,2995","734","694,1321","582,694","622","932","3518,4186","1794","891","734","647,1204","1573","1932","2393","2814","558","60,2390","1423","243,960","60,128,563,644,1519,1858","543","1829","1364","1959","1959","915","1958","734,788","1364","1908","1542,1543,1544,1545","1959","1976","771","1958,2925,2926","1573","691","60","1364","1959","2827,2828,2829,2830,2831","1436","1465,3808","2406","1959","2905","517","265","643","63","1959","308","962","547,2741","565,1118","324","734","1959","1959","1959","1959","1959","1573","1573","409,410,411","2627,2837","3211","62,1909","62","1573","3909,3910","734","60","60,3885","735,736,1860","771","63","1794","63,722,1794,3535","1890","1958,1972","1922","2388","492,521,623,835,887,888","60","582","1794,3538,3539,3540,3541","1959","60","60","1118","1959","1573","2580","2192","788","1573","1794","1118,1794","1794","1858","1245","1752,3780","265","1923","1436","1945,1946,1947","3004","1573","617,1858","634","2592","1858","1132,1133,1134","2193","1573","962","63","1066,1067","492,889","1066,1067","3232","60,154,155","-243,1449","-264,-2949","2924","2077","1118","1932","933","2523","1279","2419","1978","1932","1932","526,1963","508,1247,1248","734","1794,1890","1932","1794","1958,1959","617,726","1860","715,867,1073","647,648","237,2621","1573","233","2418","3015","1858","60,63,691","597,734,2890","1924,1925","2220","1118","262,514,524,962,1132,2878,2879","734","1507","553","226,1752,1958","4082","514,1871,2805","619,1118,1794","935,1542,1655,1656,1657","565,1794","1573","1958","734","103,842","1958","1652","734","1618","1339","1950,1951,1952,1953,2002","1958","932","1507","974","1583","265","-2046","2863","492,889","1573","60,1056,2021","1858","3714","14,22,479,480,481,482,484","265,1383","932","1364","1573","1364","243","1573","3269,3270","543,1103","1364","1364","1364","1364","1573,1859","2161","1544,3484","773","2197","1235","543,597","1958,1959","1364","1364","771,1111,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,3447","1364","1213","60","550","1118,2855","1858","1794","532","659,691,912","706,1904,1905","1794","820,2260","1929","262,1583","860,866","60","1573","60,1892","3439","740","711","1118","4187","734","1118,1858","60","-2046","1573","1573","1094","3365","734","-2046","610","1219","734","1858","771","60,521,645,646","760,1366,1890","1118,1858","60,610,626,1187","734,1118","830","-264,-2949","1015","696","696,1015","265","237,1569,2202","734","265,508","1171","364,365,1949","1573","1858","1958","1958,1972","3661","1364","1857","1958","1958","1573","1364","1364","734","1858","60,691,962,1606","734","734","-243,1449","1364","60","3610,3611,3612,3613","4130","4099,4100","3415","3120","60,63,1818","597","2359","1454,1696","1823","3252,3253,3254,3255,3256","1078","3252,3253,3254,3255,3256","1394","691,734,750","548","60,582,734","60","492,889","548","650","492,889","861,864","1818","734","750,2358","1066,1067","691","1573","2910","822,3681","558","734","605","60","733,793","1573","610","1573","582,777","550","2715","237","2443","572,3349,3350","861,864","60,-1877,-1878,-1879","1794","622,1118","60,1118,1858","645","1840","610","734","1840","1118","1118","734","1146","771","734,1823","148,1214,2016,2017,2018,2019,2020","3869,3870,4161","1020,1615","1573","549","1548","1020,1573,1638","1525","2708","2057","1573","1573","734","60","962","4075","734","1219,2301","1958,1972","734","1573","508","543,1859","543","2910","1858","1573,2364","558","1365","1118","1066,1067","819","734","813","962,1084","3035,3036","1924,1925","492,1413,1912","237,563,734","2906","1018","1932","550","3370","691","1858","1573","1573","1573","1573","255,2784,2785,2786","508","265","1573","1573","1573","1573","788","766","3617","622","548,582,610,694","543,582,610,734","508","3070","1364","1339","1180","610","1860","1436","508","691,1573,1667","1857,1858,1859","1573","4140","1219,2283","734","543","734","597","82,83,84,85","2098","1364","549","1364","734","647,2393","103","508,1247,1248","1958,1959","793","312,313,314","842","656,734","734","2521","492,889","1573","511","1958,1972","543,597","543,597","543,597","63,771","645,1867","734","535","1573","1794,1887","1573","1204,1466,1467","1573","1507","265","444,445","565","521,1336","558","2658","588,730","1963","1047,1618,1656,1705,1725,1726,1727,1756,1757,1758,1759,1760,1761,1762,1763,1764","1958,1959","60,582,997,999","60,996,997,998","1001,2279","1573","3308","508","1507","1963","1580,1582,1583","3750,3751","734","1025","1573","1573","1930,1931","1321","3056","2316","1958,1959","558,1528,2474,2475","3449","310","1162","1573,1649","1696","558,1921","1794,1890","1573","1573","526,529","842","734","1573","1135,1136","265,1958","910","1958","2668","1339","2286","1573","1573","1281,1282","3139","1958,1972","535","734","128,1399","224,225,518,1958,1959","643","771,912,962,1836,1978,2098,2102,2103","518","610","932","1937","931,932","526,1963","1958,1972","872","-2046,3814","280,281","1932","280,281,4139","284","1958,1972","3233","1364","1364","1459","1325","1932","837,838,839","1856","1573","714","1573","1932","2445","1963","935,1542,1655,1656,1657","793","1864","734","2323,2324,2326","734","1573","4101","2631","60","926","265","558,1580,1630,1631,1632,1633","1219","1573","1364","3679","1794","2234","60","1745","3056","60","2750","856","60","1963","1573","226,1752,1958","491","1361","528,1932","3795","3912","1794","60,3964","565,1887","565","1573,1913","1091,1600,3040,3041,3042,3043,3044","565,1794","1667","1573","1573","1262,1580,1663,1664,1665,1666","1573","2042,2940","734,2391","553","2223","1573","792","1958","1118","103","1298","1932","1573,2043,2044,3297,3298","1932","1461","734","734","915","2234","1958","1723","1656,1706,1756,1757,1758,1759,1760,1761,1762,1763,1764","1693","3917","60,1794","60","1860","60,939,2259,2344","60","1794","1573","60,1602","60","1573","1958","1573","4112","103","265","1245","1958","1958","1118","1573","1794,3538,3539,3540,3541","389","1958,1972","1958","1958","1220","1573","1958,1959","128,1116","612,903","2405","521","2910","1908","1573","60,548","734","2177,2550","1552","60,2935","1146,2274","1794","2631","492,889","597","2305","60,63","1573","-264,-2949,2959","1932","4007","1046","415,2009,2010","265","2009,2010","2009,2010","265","532","1514","1494","265","734","1528","734","549,581,987","60","1955","354,358","265","558,1921","1364","2910","265","3353","265","1617","492,889","1823","237,2621","734","764","128","1364","1364","492,889","491,1818","578","1364","1573","1066,1067","770","1958,1959","1364","1364","1364","1932","492,889","3762","492,889","492,889","298,299","1573","2226","1573","1573","935,1542,1655,1656,1657","1958,1959","265","1436","1958,1972","1339","763","734","265","1730","492,889","650","734","1858","1573","602,4122","265","1298,1667","1078,1854","734","60,62,63,734,1818,1890,3593,3594","610,734","2814","3115","622,1707,2278,2279","491","597,2262,2263","2355","734","734","2822","60,1428,2970,3284,3285,3286,3287","1849","734,2322","624","734","544","492,889","60,61,62,63,2014","1364","1794","2236","1573","558","939","1243","1093,1564,1565","650,921,922,923,924","734","548,582,694","1066,1067","492,889","2381","1963","265","1101","2284","734","1958,1959","237,1573","1573","3495","1097","3495","2846","1118,1214,2017,2018","691","2933","1573","265","262,1734","605","60","1978","237","1963","610","558,1921","610","659,691","1066,1067","2959","734","3762","3762","734","734","734","610","2337","1958,1972","915","1573","1573","3470","1857,1858,1859","3178,3179,3180","915","1858","1573","2490","1066,1067","1963","755","1293,1573","3858,3859","3343","1580,3237","2234","691","740","1058","1573,1914","60,2081","-264,-2949,2959","60,103,1605,1685,1686,1687","265","2508","265","1298","1857,1859","1856","514","558","677","1958","842","3733","1573","631,1573","734","1254,3795","1904","1573","265","2750","128","128,892","1459,2272","128","60,1794","696,763,1567,1568,1569,1570,1571,1572","3820","1958,1959","547,565,1860","1857,1858,1859","237","518","1507","1958,1972","1958","1857","2613","1794","1958,1959","610,734,1066","63,1573","1573","1573","60,1366,1826,2034","1573","932","401,402,1188,1189","922","3406","2745","2677","1858","60,63","734","691","734","2049","734","267","1573","958","1958,1959","1573","733","2307","1573","237","237","93","734","60,1519,2481","60,734","1132,1133,1134","1298,1573,1794","1298,1573","558","60","1118","60,1794","521,1818","521,1818","521,1818","617","1950,1951,1952,1953,2002","1950,1951,1952,1953,2002","1958,1972,2199","1364","932","1507","265","60,2030","508,1247,1248","2250","793","2910","237","691","549","2910","4043","492,889","1892,1896","3401","734","734","647,648,750,1306","60,1890,2018","532,3693","60","1117","1890","532,571,1857","1859","706,2349","1118","1858","1049,1050,1051","1298,1573","1752","1573","1364","62,63","1861","1298,1573","265","4144","543,610","734","1203","582,694","521,734,1794","734","563","1118","2441","582,694,1321","734","1222,3696","60","734","2493","535,734","1794","1958","1958","1978","1346","518,1932","1573","3617","1958,1972","492,889","1958,1959","1118","734","237","2728","1932","60,1030","265,1211,1958","1573","1573","60","60,128,2801","551,650,3799","63","1752","659,691,1573","492,548,734","514","2443","734","1857","491","1794,3802,3803","1219","2049,3777","265","1501","2490","1216","2630","734","1573","243,659,691,734,1860","1459,1583,3952","1298","3147","1364","755","594,1958","1507","2750","60,691","2750","511","1509,1752","565","1605,1884,1919","1573","119,120,121,122,123,124,125","60,923,2841","521,805","70","1858","1540","1833","1958","734","1436","1507","233","1932","734","3451","582","3389","510","508,1247,1248","691","650,734","1339","4198,4201","60","1146","237,2621","4037","1495,1496,1856","1958","691,962,2888","543,650,1852","492,889","1152","2355","610,734","60,578,1222,3550","734,1573","734","734","543,650,1852","650,1851,2443","543,650,1852","734","734","1652,1924,1925","659","1528,2494,2773","62,571,1118,1857","1573","1045","650,734","492,889","1222,3696","1858","1978","1573","2354","1958","2365","2365","2365","1573","734","558,1414","1507","1573","622","1130","265","558,1921","1498","1955","3319","1066,1067","1958,1972","341,475","1402","718,1860","265","1573","1424","2676","3392","63","647","265","1732","1573","1959,1976","1507","1219,2270","1924,1925,1926,3672","558","1573","1959","1932","1501","1959","2051","734","732","1959","1245,1857","1959","734","1959","1858","2790","1958","1573","2613","492,889","734,3032","1066,1067","734","2517","491","1066,1067","734","734","1454,2883,2884","1455","1573","1858","2310","691","734,1924,1925","3038","1573","771","3176,3177","1573","783","62","733","617","543,1859","1959","1958,1972","1958,1959","597,647,648,649","403","1959","521","1038","74,75,76","1364","1364","60,521,1079","2216","1298","1339","1507","822,1794,3217","617,1958,2606","2633,2634","3426","1859","819","578","946","1955","2825","1857","558","1932","1932","491","1573","1932","1959","429","2640","60,565,1118,2031,2033","1222,3696","1959","-243,1449","896,1573,2569","1794","265,518,519,520","3954","1573","1573","1254,3795","60","2189","1959","103","3074","1219","1017","265,872","1932","1573","60,565,1118,2031,2033","60,565,1118,2031,2033","1958,1959","793,1573","1802","1573","237,1573,1660,2919,3133,3134,3135,3136","2276","1525","1573","1573","1573","1573","1573","128,962","548","734","610","734","239,240","243,1794","1573","1573","830,1857","578,1887","547,1857,1858,1859,1860,1887","3663","1364","3499","286,287","1573","508","2763","691,734","1573","93","226,1752,1958","1958,1972","771","1932","226,1752,1958","932","1932","521,1218,1219,1220,1222","1963","2316","1932","237","734,2372","243,1958","60","265","1508,2425","3480","1684","591","294","1932","433","514","1573","2036,2037","734,2358","734","558","788,1573","549","4110","549","927","3103","60,830,2712","1540","103","255","265,539,540","1958","1507","1507","3030","734","2150","2383","734","734","3080","1573,1924,1925","60,1056,2021","1573","-2949","771","255","1794","60","63,3918","734,2391","60,1794","1364","1958","911","243,1506","1364","491","1745","2661","1958,1959","1958","387,388","842,962","60","60","1507","3449","1958","962","1507","1573","1860","60","1573","734","60,565","771,1222,1656,1718,1721,1756,1757,1758,1759,1760,1761,1762,1763,1764","3249","1056","734","4065,4066","1288","582,610","1066,1067","601","3322","1794","63,734","1857","1755","60,734","60,548","1857","521","60,548","1597,1599,1600,1601","2000","1854","558","558,1921","265","1076","1958,1959","1573,3022,3023,3024","1573","610","1958,1959","265","1573","128,1399","226,1752,1958","226,1752,1958","514,1020","265","1958","1920,3989","514","1222,3696","610","1010","1917","60","1,2,3,4,5,6,7,8,9,10,11,12,13,15,16,17,18,19,20,21,22,23,479,480,481,482,484","492,889","93","707","1459","734","1826","237","734","1958,1959","714","60,548","1066,1067","492,889","492,889","889","1857","-2046","1958,1972","1573","1861","793","701,1553,1554","1858","526,1963","650,734","1573","535","2239","569,647,648","22,479,480,481,482,483,484","935,1542,1655,1656,1657","1858","2316","734","60,1860","3776","2490","1118","610","1840","734,3653","63","60","1436","535","1537","1573","1860","423","1932","265","459,460,461,462","535,1840","1103,1117","962","60,565,1863,2031","60,565,1863,2031","1197","734","734","1573","492,889","1573","265","2066","2066","1573,2873,3241,3242","714,1276","2556","2430","1573","1573","491","60","1066,1067","1514,1525,1573,2983,2984","1573","612","787,987,1856","1066,1067","1573","60","1118","-2046","1364","237","1646,1678,1679","2141","1573","962,1532","1507","1573","60,61,62,63","1963","1339","776","255","2130","1950,1951,1952,1953,2002","1573","1364","1142","1074","1958","-2046","2664","1507","271","265","237,2621","610","1963","1298","1958,1959","1364","1573","793","1573","734","60,128","543","734","60","734,1001","734","3955","1976","2049,3777","356,357","1958,1972","1009","60","1958,1972","912","492,889","1935","1573","543,1353,1354","368,369","1932","1414","1958","265","1857","734","465,466,467","734","103,4020","659","931,932","691,1001","4110","535","750,1306","2201","535","1958","3617","1958,1972","1573","1364","962","60,1794,3316","60,1794,3316","1917,4203","1426","1963","996,997,998,999","288,426","1325","876","1958,1972","1932","60,601","1858","514","565","128,543,1607,1857","2823","3209","1573","3617","1573","514","734","1573","1730","265","1118,1794","1858","622,706","1364","1348,1573","610","1573","2551","1573","1573","597","734","1020,1573","60","521","1932","1222,3696","1222","1222,3696","1958,1959","3060","3218","962","1197","514","1958,1959","1640,1641","1361","1859","237","565,1222","1573","60,551","1958,1959","650,734","514","265","4108,4109","1794,3538,3539,3540,3541","1573","1219","1364","60","543","1339","734,1794,1890","1958","1958","60,1794","691","3617","-2046","1254,3795","610","1020","1876,1877,1878","1955","1328","2959,2960","771,1573,1696","526,1963","1573","543","1406,1512","1573","755","237,1939,2621","1963","1040","63,1573,2550","2804","508,1247,1248","932","492,889","1794","341,342","2674","265","1573","1417","1858","1298","63,1366,2038","1091,1600,3040,3041,3042,3043,3044","543","1573","508","3680","734","2760,2761,2762","518","1958,1959","915","650,734","734","1794","237,920","128,1666,2693","694","691","1958,1959","1485","597","1573,2043,2044","1683","2910","2466,2467","1677","1573","60,1573,1796,1797","834","1174,1573","1955","1932","1958,1959","1794","1573","128","819,1222","514","807","1573","597","734","1958","492,889","543","2361","1573","1573","60,548","1573","265","1573","1932","60,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","514","1573","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2308","1745","1146","1573","650","265","549","-243,1449","1958,1972","1118","1573","1573","265","1858","508,1247,1248","2238","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","514","1573","1794","1958,1972","1958","1958","2324,2325","243,617,771,1436,1646,1678,1679","60,1694","1364","558,1580,1630,1631,1632,1633","1364","1573","1364","1364","1364","492,889","508,1247,1248","1976","2206","1958,1959","2443","1573","537","1958","492,889","734","1958,1959","1436,1437","962","610","60,1796,1797","1958","265","1958","1958","60,2382","962,1731","2212,2213","2213","1960","824","1051","985","734","1958,1972","431","1174","1573","1857","1549,1550","1349","1958,1959,2862","1573","1958","1573","1752,1958","4121","544","1958","1637,1638","1794,3538,3539,3540,3541","787","1932","1857","734","535","734","734","734","1365","1958,1972","939","1222,3696","508,1247,1248","771,1752","1528","532","1858","1794","1573","514","60","4174","1573","1573","734","2758","1421","1364","1364","3104","1118","1958,1972","1573","1025,1219,2237","1573","643,962","734,1216,2586","2299,2595","1573","1963","1890","1720","1364","734","521","1958","659","243","508","1639","492,889","1890","-3263","265","1573","265","701,1553,1554","1794","1573","1963","-3851","3833","1573","1958,1959","549","265","1958","1573","508","1058","842","734","763","734","1860","1883","60","962","1126","1573","734","518,1958","4110","70,71","734","1857","521,1818","1573","262","1958","237","1245","1066,1067","734","60","734","1573","2381","1573","1364","1118","60","60","1794","1794","1573","60","1118","128,771,892,1647,1648","2792","1364","265","1573","367","1887","1118","366","578","526","550","3229","623","1667","226,1752,1958","565","1364","1573","492,889","492,889","60,548","1118","1533","1958","1515","549","1573","2234","2822","2631","1958","518","265","63","1963","265","793","763","610,734","734","514","1932","912","600","1573","1932","563,734","734","734","694,734","714","4208","622","1118","1268","1573","1364","1794,3538,3539,3540,3541","4048","1794","526,1963","4028","60","1573","1031","1573","2998","1573","1573","793","1197,1204","1573","1932","1958,1972","1573","558","4005","734","3109","60,61,62,63,2014","60","939","3144,3145","63,1366,2038","2340","548,582,694","610","734","1932","1573","93","60","610","1313,1319","492,889","693,1847","734","543","588","492,889","734","734","610","543,955","581,610,734","492,889","1818","1058","1958","1270","1932","2381","1222,3696","793","1922,2646","1197","-2046","558,1921","518,1958,1959","2910","265","1364","2291","2009,2010","221","3692","61","1958","2910","-2046","915,2157","1066,1067","1573","897,1932","1958,1972","237","1118,1656,1756,1757,1758,1759,1760,1761,1762,1763,1764,3547","1573","1932","1573","558,2383","915","1794","1958,1959","1573","1958,1959","3654","543","1573","1959","1573","793","3465","610,734","579","1573","60","508,1247,1248","93","1573,1918","2534,2535,2536","1959","1959","1958,1959","-2046","4107","1959","633","1323","1959","1494","610","1959","265","60,61,62,63,2014","1256","734","1339","2356","492,889","492,889","1066,1067","1339","734","709","694","62","3545","734","734","60,1197","60","1959","1118","734","1959","1858","128,892","1573","1976","2316","237,2621","518","2046","543,1859","3376","521","1959","755","1573","265","565","1959","1683","1959","2881","3952","543","60","1959","1364","643,905","3067,3091,-3093","610,650","1959","514","233","1507","1994,1995,1996","1794","1489","1794","4058","1025","60","1364","60,1118,2997","2094","1959","1959","548","610,734","1958,1972","2490","1858","1856","1222,3696","1859","1794","1222,3696","563,714,734","60,1222","536,622,689,1860","-243,1449","1959","1959","60,565,1860,1863,2031,2032,2033","398,399,400","1963","1219","362,363","734","1963","60,1656,1708,1756,1757,1758,1759,1760,1761,1762,1763,1764,2987,3476,3477","1058","793","514","60,565,1118,2031,2033","618","1197","2354","60,128,1118,1470","1544,1557","1958,1959","1573","962","581","1798","771,1644,1645,1646","1955","1908","755","1494,2563","63","1729","937","233","1958,1972","1858","755","734","1963","2007","842","60,1118,3099","549","536,714","1470","237,915,2621","1573","1932","1364","1174,1573","1958,1972","756","992","509,2499","1752,1958","1958","433,434","763","3617","1573","1132,1133,1134","1958,1959","243,787,3052","543","912,1245,1361","1901","1858","2910","288","1364","3536","3331","261","1118","1573","103","548","60","1003","734","60,1056,2021","60,2022,2023","491","1958,1959","2724","1573","1018","1364","1197","376,378","3942,3943,3944","511","273","128,1605,1608,1610,1611,1612,1613,1614","1958,1960","1960","622,1153","2910","1364","1364","226,1752,1958","3409,3410,3411","60","60,2731","1958","558,1580,1630,1631,1632,1633","60","714","771,1605,1719,1720","237","60","602,734,3531","1573","1858","60,691","1097","734","60","1932","60,2815","734","535,581,643,650,1185,1186,1187","60,1118","543,1859","1174","1963","24,25,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,498,499,500,501,502,503,504,505,506,507","1262","673,674","60","549","691,962,2888","237","265","1909","492,889","-264,2092,-2949","597,734","60","255","1573","1958,1959","1958","1958","1955,1976,1982","1958,1959","1929","1020","255,390,391,526,1939","1364","3610,3611,3612,3613","3610,3611,3612,3613","24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,498,499,500,501,502,503,504,505,506,507","1958,1959","1066,1067","3252,3253,3254,3255,3256","60","1066,1067","1066,1067","535","2227,2228","691","1860","771","63","912","2389","1573","1222,3696","1573","1573","1573","544","1864","582","1958,1972","543","543,631","734","1436","734","1958","1137","1499,1500","60,565,1859,2031,2033","1222","1958","1364","2910","2939","1573","610","734","2396","3360","1409","237,1938,1939,2621","1573","1573","1573","734","2602","1118","1794,3538,3539,3540,3541","806","1573","4076","3762","2009,2010","558,1580,1630,1631,1632,1633","1573","691","3841","518","1963","793","1058","1958,1972","265","394,395","508,1247,1248","1932","1958,1972","63,3683,3684","793","691,734","610","1958,1972","3194","492,889","60,492,667","734","1436,3140","521","892","2873","1245","3130","1573","532,1338","793","1364","734","1507","1573","565","1573","60,61,62,63","1958","1963","226,1752,1958","1239","1364","1573","2930","1573","2450","3081,3082,3083,3084,3085","1858","1932","1219","2551","1573","555","1932","1860","544","1932","919","372","1013","788","3542","1573","543,1859","1958","265","761","1364","582","1955","1962","243,260,1962,3871,3872,3873,3874,3875","1958","1958,1959","1963","1963","60","1794","514","1578,1579,1580","1573","1573","1963","1573,1794","1958,1959","771,1836,1919,2099,2100,2101","1932","932","932","886","635","922,1245","3617","442,443,508","237","1958,1972","514,842","508","265","543,650,1852","1573","842,3617","793","1573","2542","2620","427,428","1573","1254,3795","3795","1573","1958","714","1963","1861","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","734","1573","2177,2647","1859","492","2316","-243,1449","265","1963","1573","60,63,691,1366,2038,2039","734","1573","543,650,1852","2126","686","2126","1963","1091,1600,3040,3041,3042,3043,3044","2333,2334","128,1118,1348,1389","1908","610","492,889","1573","3064","508","1794","1364","1118,3388","763","643","543","3555","1093,1564,1565","1066,1067","2710,2711","1023","734","1486","1364","1364","1099","62,4150","935,1542,1655,1656,1657","226,1752,1958","128","492,889","492,889","478","60","2166","1364","1960","563","734","1001,1078,3150","558","255","4138","1020,3358","1573","610","558,1528","1225","822,962,1361,2177,2341","1573","723","563,714","535","2370","1066,1067","3303,3304,3305,3306","1307,3195,3196,3197,3198","610,734","1459","678","859","1507","1908","265","543","3626","1573","2009,2010","2009,2010","582","2368","1932","734,1573","265","3953","761","650,1850","734","492,889","1364","60","1573","678","984","984","1364","771,4062","492,889","734","2381","558,1921","1794","265","1573","237,2621","1910","1963","508,1247,1248","1066,1067","1573","793","1573","1321","336,337","734","734,2322","2309","1932","1963","1325","1858","1958,2670","792","237","1573","1958","3617","237","558,1924,3642","491","60","4196","644,691,1158,1205,1857","1219","255","643","771,3713","1959","3519,3520,3521","3519,3520,3521","3519,3520,3521","265","1373","60","1573","1958,1959","1963","2270","549","1932","60,61,62,63","1174,1573","63","2186","4033","3470","2009,2010","1364","1364","1364","1573","3888","1573","1573","1859,2385","734","60","2525","1573","1667","612","1573","1573","265","-243,1449","265","587","1452,1453,1454","738","1573","1573","1890","508","128,491","1573","1857,1858,1859","1958","1298,1573","793","128,771,1399","128","763","1958","508","1932","2358","1573","1794","1364","1958,1959","2243","60,63","1573","1958,1959","1958","650,734","60","2607","1958","2316","558,1921","3617","985","492,889","1573","912","1957","60","1922","492,889","237","734","1858","1958","265,550","3634","60,3525,3526","1859","1573","1573","22,479,480,481,482,483,484","986","1288,1325","261","508","734,1887","2631","3547","1958","1573","3778","1858","492,889","1958","1963","1963","1958","518","3409,3410","734","2631","1058","1573","597","473,474","1143","543","521","247,248","1573","1364","1703,3877,3878","1118,1222","652","492,889","226,1752,1958","1015","3699","793","2600","1802","226,1752,1958","265","2358","1932","128","2351","610","2437,3245","3449","1932","-2046","1459","63,1890","1573","1958,1972","2748","2017,2018","560,561","3992","1794","740","1336","1881","2889","2157","973,1958","1794,1890","734","1573","2443","734","1573","1573","60","1573","1177","1932","1932","932","915","1118","1859","1573","60,128,1591","60","2234","1573","1573","2587","2198","582","1222,3696","610","2365","2365","734","1958,1959","734","3631","1573","1470,1890,3267,3268","734","610","1960","1932","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","3643","1573","1066,1067","932","1963","558,1921","1146","571","1858","734","1364","915","1573","1959","549","1573,-1575","282","2316","1959","1573","1890","1573","1573","1959","2495","60","610","734","1865","60,61,62,63","734","63,691","1573","1959","1959","1680","1959","543,4171","1364","1642","1959","1573","734","1958","508","962","1857","1652","265","1959","60,597","1041,1042","1222,3696","1367","1959","1959","550","1573","1447","1573","2777,2778","1955","1958","1794","1222,3696","60,565,2031,2033","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","1222,3696","694","1959","514","236","2177","60,547,565,1118,2031","1856","1794","1794","1118","1222","558","243","1959","1959","1219,1573","2116","1980","1963","1958","1959","1959","1959","2204","1222,3696","508,1247,1248","2478","734","2519","2316","265","1573","1573","3501","2565","610","535","1533","1436","734","1963","1932","612","755","1669,1670,1671","272","2639","1976","1573","3828","1860","1860","1573","1352","1487,1488","1963","1573","1958","622","265","1578,1579,1580","1932","992,2499","1932","1932","1958","1573","237","734","2316","1958,1959","734","60,1890,2310,3263","734","734","60,3160","1438","492,889","1331,1573","610","3731","1958,1972","265","962,1559","2525","243","1364","3275","1329,1361","1020","267,268","265","60","3080","1858","265","565,1222","237","3687","1066,1067","492,889","492,889","1963","656,734","696","1245","659,1859","1573","1752","1573","518,1963","2089,2090","1348","832,1923","1858","1573","514","734","2443","543,650,1852,1853","563,714","243","491","1573","508","1573","3688","237,3471","1858","1860","1573","1361","60,565,1864,2031,2033","2195","650","60,565,1794,2031,2033","1219","1573","1573","734","1298","734","1958,1959","678","1794,3538,3539,3540,3541","1573","565","2009,2010","1283","1515","278","610","492,889","734","1573","734","3617","551,771","1573","1058","1857","1573","842","2628","610","3761","1573","1958","611","734","265","1573","492,889","1573","914","1573","1604","558,1921","1364","492,889","755","1958","1573","1958,1972","912","734","492,889","1573","543,597","755","1245","1958,1972","1963","1958","265","1958,1959","996,997,1000","3868","60,1904","60,61,62,63","1219","1958,1959","734","288,289","1963","962","2572","2572","734","691","912","1857","3128","734","4195","734","2470","2127","734","2196","1958","-2046","1013","1963","1963","558","1222,3696","1963","3790","771,1644,1645,1646","1573","1573","985","771,1644,1645,1646","1958,1972","1932","1364","1963","1245","1066,1067","2787","771","60,61,62,63","1170,1171","317,318","492,889","734","491","2899","1573","1219","1573","962","543","1859","62,536,771","1573","60,1794,3316","237","265","4125","1573","60","2076","1091,1600,3040,3041,3042,3043,3044","1573","1573","1932","60,61,62,63","1963","60,61,62,63","1573","526","1932","1245","1958","-243,1449","526,755","2036,2037","1364","2887","1834","771","958","610,1320","3542","508,1247,1248","964,1020","1573","734","60","563,714,734","1573","514,962","1573","60,514,558","2381","1118","650,734","1359","695,696","3671","2409","1573","237","1364","2307","492,889","734","3941","915","2009,2010","2009,2010","2009,2010","2009,2010","2645","549","-243,1449","1963","691,1118,1794","265","237,1652","915","1963","1172","844","3504","942","1364","60","4019","492,889","265","1539","2761","2761","4063","1364","610","701,1553,1554","1857,1858,1859","1547","564","1526,1527","1066,1067","526,1963","1963","1963","1020","1668,2345","237,558,1437,1592,1593","1958,1959","63,597,691,2517","694","1066,1067","492,889","1917,4203","526","1361","245","2254","544","2757","2383","2910","237","492,889","508,1247,1248","492,889","714","734","60","962","1573","1573","558,2261","772","1573","1573","60,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,220,1771,1774,1775,1776,1777,1778,1781,1782,1786,1787,1788,1789,1790,1791,-1793","265","1364","563","1245","734,3122","279","492,889","1958,1959","1106","2009,2010","60,61,62,63","691,734,1794","2576","734","60,61,62,63","2492","2358","1573","1963","60,61,62,63","511","1859,2385","1963","508,1247,1248","1573","734","1976","1908","1364","1364","1254,3795","93","265,1958","1917","1963","1908","965","659","1573","912","1932","128","60,128,1661,1662","1118","265","1573","3474,3475","1958","2316","1364","1364","1178","1197","511","1958,1959","3655","1652,1924,1925","1956","1913","1254,3795","265","1958","734","3450","1364","103,3913,3914,3915","647,2393,2696","734","1932","2910","1573","1118","734,1215","265","1958","3029","734","1355","1958","1971","1573","243","2305","1573","1890","932","518","1858","60","549","103,3843","1003","535,734","1502","1118","694","582","2910","2910","1462","265","1364","1932","1958","1573","518","2316","622","1959","691","2391","734","492,742,743","733","1058","1364","1351","1958","1958","734","508","1958","958","1459","691,1856","740","111","714","1958,1959","1573","1573","265","3026","736,831","1963","1825","2164","734","1066,1067","237","60","3462","60,1794","814","1573","3794","60,1796,1797","1606","543,650,1852","492,889","691","543,650,1852","953,954","568","1444","3153","755","1144","543","1932","1857","1573","3080","1573","492,889","2672","1908","1958","2365","2365","1208","1573","1573","3347","1932","734","1364","1528","1932","932","1958","1573","2519","1958,1972","734","1963","237","1573","559,734","1958,1972","1364","265,518,1377","2325","610","1959","1932","549","237","60,597","1066,1067","734","581,582,979","492,889","1118","1932","1958","1573","1959","1573","1958","508,1247,1248","1958,1972","1959","1573","1117","60,1079,2230,2231","1959","1959","1573","1976,3445,3446","1959","1932","612","1958","3067,3090,3091,-3093","563","1959","1959","93,1365","1222","1864","1959","1932","1959","1963","1959","1963","1959","1222,3696","376,1675,1676","1859","60,565,2031","1932","1959","1959","1958","1573","691","1364","60,565,1118,2031,2033","1932","1858","1573","1348","1809","128,543,892","1932","1958,1972","755","1958","1932","1960","548,610,734","734","1958,1972","1073","793","226,1752,1958","1857","1932","1573","508,1247,1248","265","1578,1579,1580","1963","932","1963","1573","1958","1097,1217","1573","1859","521,1890,2310","619","806","734","1573","1858","4126,4127","1364","1573","514","1494","734","734","1364","691,734","1932","2641","543","1955","1364","1364","644","734","508,1247,1248","60","1325","678","1573","571,734,775","1958","1922","670","1533","734","691,1573","492,889","492,889","328,329,330","3432,3433,3434","60,565,1794,2031,2033","1558","1958","521,1858,1859","60,1858","237","265","508,1247,1248","1958,1959","1023","1958,1972","1415","257","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","2791","265","4137","3610,3611,3612,3613","60,912","237,1939,2621","1573","1573","548","1066,1067","3079","3011","237","1858","1696","265","1025","771","793","60,565,1863,2031","1015,1298","3660","1507","3080","610,734","1460","1963","734","544","1857,1858,1859","548,1339","1573","734","562","1219","1573","734","1861","1025","60","3184","1573","612","1963","1364","1860","1958,1972","1339","60","610","514","60","558,1921","3617","1013,1266","1573","265","610","492,889","1364","1928","4137","543,597","526,1963","1963","1963","253","1573","2910","1958","734","734","1573","1573","1364","2572","734","554,555,556","596","597,1106,1307","610","3617","1963","535","1364","1932","734","341,342","2316","1857","1339","1015","3687","1573","643","1932","1958,1959","543,1859","1011","734","1958","1858","237","1066,1067","1932","935,1542,1655,1656,1657","1524","1364","265","1881,2669","60,622,645","1573","1958,1972","-4113","1150","1254,3795","1573","237","2966,2967,2968","265","612","508","1118","962,1511,2933,2934","3086,3087","1908","3547","-243,1449","-243,1449","-243,1449","226,1752,1958","60,3311","832","60,61,62,63,2014","3478","2040","1963","1573","2812","1963","1958","3359","734","962","1573","60,1167","60","1861","1066,1067","237,2621","1955","2301","237","2910","734","962","763","988","1450","714","61,1214,1859,2015","492,889","1573","265","492,889","610","288,309","1025","492,889","1364","2009,2010","-873,2009,2010","2009,2010","2009,2010","2009,2010","-243,1449","1963","1963","733","3815","1573","912","95,96,97","-243,1449","1364","1364","1364","508,1247,1248","1958,1972","1963","1339","2446","1958,1972","3409,3410","265","1573","1364","912","1573","2154","1573","691,1839,1901,2281","1066,1067","1932","93,1688","1573","1573","60","1860","106,3527","1288","1932","610,650","1958,1959","1958,1972","755","492,889","60,61,62,63","1573","1963","1932","597","1573","734","2411","1958,1972","1573","1573","1361","521","1097,1427","1066,1067","60,61,62,63","2910","1932","2492","734","1364","1364","1364","1958,1972","1958,1972","492,889","265","1958","1364","1573","1573","1573","1109,1110","718,766,1109,1110","915","3371","1573","3408","60,61,62,63","1752,3971","841,1932","1219","3834","1958,2003,2004,2005,4202","237","1573","1573","734","508","2608","4176","1917","1058","2365","1963","734","60,61,62,63","2270","769","262,1325","1365","265","2355","226,1752,1958","1573","518","1859","2094","1932","3844","755","548","1932","1132,1133,1134","1958","1573","2177","4034","610","563,714,734","-2046","532","612","265","532","1177","1298","1958","1958","734","733","985","558,1580,1630,1631,1632,1633","1958,1973","734","1688","306,307","2009,2010","3404","3111","63","3144,3145","939,2344,2809","1058","1958","1066,1067","734","734","691,1573","610,734","1058","1058","1174,1573","1959","597,656","1573","1559,1573,1654","734","1958","1958","2365","544","1963","1858","1365,2082","1976","1364","565","1794","60","1339","265","720","1573","1959","1219","1361","1573","1573","763","3496","842","2903","1573","1859,1864","1573","1066,1067","1573","1573","1932","1959","758","523,524,525,1573","1959","2885","1959","1959","1959","1118","3854","1222,3696","3027","1963","734","1958,1959","734","1932","1917","1525","-264,-2958,-2959","1222,3696","691","1573","2295","915","1958,1972","1794","1364","3652","1857","60,565,1863,2031,2033","2036","1222,3696","60,565,1863","1860","1959","60,61,62,63","1958","1959","237,558,2787","492,889","60,830,1859","1858","60,565,1118,2031,2033","1573","491","447,448","793","1958","1573","1963","1260","1932","1062","3341","128,771,892,1647,1648","1932","932","1932","1909","811,812","1958,1972","1958","1858","1573","992,2499","1932","60,61,62,63","1477","2040","1573","1066,1067","734","1426,2905","1958","1313,1314,1315,1316,1317,1318,1319","492,889","1573","508,1247,1248","1573","1219","3269,3270","3323","1958","265","1364","1958,1972","60,61,62,63","983","60","3347","1573","243","1890","60","543","60","1794","1963","1573","1794","265","265","1335","-2046","1963","1364","1963","1939","1525","1573","543,650,1852","1298,1573","734","2355","1066,1067","1837","755","1963","1963","1958","1191","734","60","1245","60","2880","1003","582","906","2355","60,548","734","1573","1573","1066,1067","1688","1823","1823","1573","1573","3034","1219","1573","1066,1067","1573","60,237,612","1958,1972","544","1932","1363","1963","1058,2217","3326","691","2695","734","492,889","1963","1578,1579,1580","508","543,1573","1436","1573","793,975","1573","793","1958,1959","985","1963","734","2350","807","-2046","2910","734","734","1963","60,61,62,63","60","1958,1972","1932","1958","1962","1118","1020","1963","2316","1958,1972","1573","582","2959","1573","1963","60,61,62,63","1573","243","60,2788","1573","-4113","734","1963","1020","1963","2792","1348","1573","237","60","734","265,528","1118","1963","1963","1310,1311","793","1963","734","3860","60","650","265","734","1958","60,73","1958","508,1247,1248","60,2381","3810,3811","1426","237","612","981,1118","511","492,889","2208","962","1573","514","1924,1925","1858","60,1794","1635","734","689","1573","912","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","1958,1959","1083,1084","1958","707","1573","978","1857","549,612","1182","734","1932","1364","1195","1963","1958","1963","1958","1958","1858","526","1573","1573","1963","508","1963","734","1573","508,1247,1248","265","610,1339","1960","508,1247,1248","2910","1573","1066,1067","526","1573","4205","1963","265","1013","1858","508","1573","1917","1106","60,61,62,63","1958,1959","60,61,62,63","60,61,62,63","1364","265","1573","842","3795","1963","1254,3795","1254,3795","1254,3795","2622","1573","558,1580,1630,1631,1632,1633","549","508","2525","1339","3712","508,1247,1248","1547","1859","612,967","2047","1944","1558","1963","4001","60,61,62,63","734","492,889","1364","1924,1925","265","1932","1963","1066,1067","1058","1956,1958,1959","1958,1972","265","1856","1472","1798","543,860","508","1020,1573","1573","2802","597,612,734","2207","60,582,900","1963","3617","1457,1458","1157","1963","1958","1958","265,1210,1958","265,1958","771,2036,2037","3143","550","1958,1972","492,889","492,889","1958","491","932","1167","1963","1752,1958","514","1958","793","1040","1397","-3200,-3201,-3202,-3203,-3204,-3205,-3206,-3207,-3208","3911","397","60,1794,3244","514","751","1573","581,1845,1846","1058","763","1573","60","755","734","2365","1573","2910","1752","511,1200","2008","491","1958,1972","265","842,1573","528,531","265","565","1858","961","508,1247,1248","582","265","1959","290","60","1963","1959","1959","1963","60,734","348","734","1932","1222,3696","1959","1578,1579,1580","1932","1656,1756,1757,1758,1759,1760,1761,1762,1763,1764","60,61,62,63","770","563,771,1053,1859,2725,2726","60,565,1118","1963","3848,3849","1573","1573","1958,1959","1573,3352","755","1573,1913","60","734","1932","1932","63","1474","451,1191","2289","1932","1963","1932","2347","1960","508,1247,1248","734","1958","1222","610","60,61,62,63","103","2164","3165","3412","1573","508,1247,1248","1364","1818","734,1818","543,863","535,650,734","1936","1908","915","265,1806","1352","550,1118,3621","622,1197","60","1858","3998,4046","915","265","962","1963","610","1963","1573","1860","-2046","889","22,-61,479,480,481,482,483,484,-2046","508,1247,1248","1958,1959","521,955","1573","1044","1181","1917,4203","544","1857","2676","265","612","1537","793","1917,4203","1958","734","1573","2049,3777","734","734","612","1573","526,1963","1298","1471","1364","1066,1067","734","255,678,3700","1020,2552","1908","1932","63","60,61,62,63","1963","1958","558,1528","-2046","1958","1962","1963","1932","1537","60,1794","1481,2303","1958","2070,3055","1958","60","1932","1573","1573","1254","622","508","3727","1924,1925","2562","734","1573","1963","1556","1573","1573","1932","1573","2886","521","979","1963","1963","-243,1449","2740","2740","734","508","2617","1963","1573","643","549","734","3116","1963","1573","265","549","2009,2010","2009,2010","-873,2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","1537","1908","563,714,734","1573","755","610","265","734","492,889","265","1573","1364","1932","1958","526,1963","922","1963","1932","265","1958","1963","265","1573","1958,1959","1066,1067","734","1573","2681","1573","1298","3292","1963","1783","1573","558,1921","1573","1097,3289,3290","1106","60,61,62,63","255,262,4125","1559,1573,1654","1364","1573","1573","1364","1364","1364","1013","1573","761","1963","492,889","1958","1066,1067","60,622","60,61,62,63","1364","612","2302","1829","1958,1959","1857","60,2094,2120","1573","1364","725","1573","2851","734","243,843","687,1165","1958","3775","696","2522","1573","734","1573","1859","1364","1058","4064","2084","1219","265","1222,3696","1958","793","1402","1958,1973","1908","2413","1058","2316","3026","341,449","1932","1364","3721,3722","2365","2365","932","1794","1339","2643","1573","1963","265","932","3833","1963","1544,1557","1531","1997","650,734","243,787","1364","1959","1348","1908","1959","2203","1222,3696","1959","1243","1256,1398","734","734","1959","1958,1972","1963","1963","1573","1573","1573","60","1963","1959","1422","1794","1794","2270","622","1959","1573","60,565,1118,2031,2033","565","717,718","1908","1573","1544,1557","1958","1037","1918","1573","1911","3303,3304,3305","1573","1932","1963","1573","1960","1958,1960","237","1963","1963","932","3265","1958","1573","1339","-2046","1958","544","932","2453","1586","237","1932","492,889","60,61,62,63","1958","60","2324,2325","3621","734","1158","60,1118","734","1857","1963","1932","265","265","622","932","265","1573","1963","1958","1573","472","619","1908","761","60,524,1307","1858","564","3721,3722","563","605","912","1222,3696","60,61,62,63","3211","1958","707","60,1794,3316","60,61,62,63","1956,1958,1959","2316","1856","860","1963","1958","734","1958","1963","1339","1958","994","1573","734","60,61,62,63","626","1932","612","771","1860","453,454,455","3400","763","1333","2680","1637,1638","650,734","1794","1958","734","1958,1959","1958,1959","2566","1547","691","1963","1573","1573","511","265","793","549","479,480,482,3119","1955","582","471","3429","1958,1959","1118","1436,3285","1573","2886","2886","1058","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","60,61,62,63","1963","1509","2910","265","128","1963","734","733","2942","1573","1573","1958,1972","1958","3056","734","734","1066,1067","1364","1364","1364","1958","912","1963","3290","60,61,62,63","1958,1959","243,617","1058","1364","1364","1364","2190","1411","1890","1573","1963","2298","2118,2119","1364","1963","1963","128","60,61,62,63","420","1573","3062,3063","60,61,62,63","1573","1932","912","1459","1364","103,1656,1735,1737,1738,1739,1740,1756,1757,1758,1759,1760,1761,1762,1763,1764","1573","1932","60,61,62,63","1355","1958","1963","558","1958","1573","60,1857","1573","1573","1066,1067","1677","1534","1932","3617","1175","1364","1040","2327,4198,4201","1932","1058","239,319","761","1364","2009,2010","2009,2010","2365","1963","932","2127","508,1247,1248","1573","526,1963","1959","1959","265","1908","734","60,61,62,63","612","1542,1580,1669,1670,1671","511","1959","1963","1958","2270","265","511","508,1247,1248","396","2155","1958,1972","508","734","3259","1963","1958","1958","1222,3696","514","1459","1433","1219","237","1958","1958","1222,3696","912,1752","354,358","1963","1963","-2046","2443","1037","1573","612","265","60,1871,2033","912","60","1963","1908","2009,2010","550","734","265","2910","1932","60,61,62,63,2014","2009,2010","508,1247,1248","1573","2910","1963","265","1932","3721,3722","2792","60,61,62,63","1037","1932","1338","1994","3832","1573","912","1963","771,1794","3795","-1603","508,1247,1248","734","405,406","612,626","1932","610","1994,1995,1996","1858","1955","1958,1959","734,1035","2494","2009,2010","2009,2010","2009,2010","2009,2010","265","1963","1932","60,61,62,63","3055","755","60,622,1858","734,2448","1364","2604","1189,1373","1856","60,61,62,63","842","508","761","1058","1963","1537","1958","60,61,62,63","1932","442,4143","1573","4147","733","60,61,62,63","2179","912","793","1459","2574","3035,3036,3037","1364","265","1573","1958","265","678","1958","528,1963","1963","734","1013","1959","3479","1573","60,61,62,63","1026","1950,1951,1952,1953,2002","1364","1909","565","1958","1151","60","60,3244","939","939","1573","1058","1058","1932","912","1958,1972","3796","508,1247,1248","610","237,2944","1932","2009,2010","60,61,62,63","60,61,62,63","545","1537","1040","734","548","1908","1573","1573","1752,1958","1932","1963","60,565,2031,2033","1963","1573","1544,1557","4092","265,1340","508,1247,1248","755","1573","1963","1963","1406","2667","1958","1573","912","612,1219","521","265","1963","1963","1573","1066,1067","1963","1859","1908","3473","992","60,1193,1194","265","2548","60,1860","793","1573","1573","3491","1364","265","1963","1573","2935","1858","1794","734","558,1921","1573","656,761","2789","1958,1959","518,1932","1958,1959","761","1573","1958","60","2513,2514","2833","60,61,62,63","1963","265","734","597","1058","1573","1573","1197","2009,2010","2009,2010","2009,2010","2009,2010","962,1436","265","1932","1963","626","3721,3722","1606","734","558,1921","1858","1573","792","60,61,62,63","60,61,62,63","2009,2010","1025","60,61,62,63","265","1963","549","265","1857,1858,1859","1066,1067","1958,1973","1932","1932","912","265","265","1867","1932","2910","2152,2153","1958","1958","1963","3143","1573","265","450","2009,2010","596","4051,4052","939","3855","1058","766","2009,2010","544","1963","1573","2910","1364","1485","763","1219","1959","734","1959","1537","1963","2142,2143","1959","60,61,62,63","1958","1361","1810","508","1958","1958,1972","1573","1963","1932","2428","3448","2931","734","321,322","1963","1963","1858","1963","558,1580,1630,1631,1632,1633","12","734,2391","1406","514","265","1932","1932","2819","1794,3538,3539,3540,3541,3542","60,61,62,63","1573","1470","3721,3722","558,1921","4207","1459","2604","734","544","1958","2439","1365","1573","237,2621","1352","1132,1133,1134","2240","243","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","2009,2010","277","1958","1573","2266","526,1963","1932","492,793","612","1963","1963","3143","265,3307","755","734","1291","1963","1958,1973","1958,1973","1932","1013","1529","733","2009,2010","3436","1860","1958","550","93","1573","1573","932","1573","508","60,2935","617","2142,2143","60,939","734","1958","705","103","1459","508,1247,1248","1924,1925","60,780,781","2391","912","2480","1400","60,73","2009,2010","1573","763","508,1247,1248","1963","60","1226","1573","1963","1963","1364","508","643","1197,1440,1859,1864","1573","1573","1963","3795","1963","1037","1573","265","912","2009,2010","2009,2010","1963","265","266","4014","2325,2328","60,61,62,63","1963","3721,3722","1857","3798","634","3143","1298","2009,2010","1436,3285","1860","1222,3696","3366","549","1908","2910","1963","265","1298","1573","526,1963","292,293","1219","1573","2961,2962","1858","1459","514","1932","265","265","1958","1932","1963","1573","446","2810,2811","2009,2010","1573","3721,3722","1963","1573","2095,2096","543","3795","1890","1573","701","2009,2010","558,982","511","1963","842","60,61,62,63","1958","1573","733","912","1958","1958,1959","3678","1573","915","2009,2010","508,1247,1248","1963","60,61,62,63","1963","60,1794,3316","1963","1963","1573","518,1963","493,494,510,511,4180","1222","60","60","1573","1932","1963","2316","1573","1573","495,496","1573","2009,2010","3721,3722","128,569,892,1860","508,1247,1248","1573","521,733","3721,3722","3721,3722","763","3633","237","885","1537","237","734","1794","1963","60,1307,1348,1907","912","1537","1229","1963","1963","3317","1573","1963","1859","3721,3722","2783","60,61,62,63","508","1492","3088,3296","1573","733,1197","1963","1963","1459","3721,3722","1491","1963","1963","612","3721,3722","1573","3721,3722","1963","1860","2613","1958,1959","1459","3721,3722","1197","265","912","912","60","2208","60,550","3721,3722","1092","3723","265","1573","1573","1963","93","563,733","2009,2010","262,1734","1963","1016","3721,3722","2009,2010","622","1025","3544","1573","689","549","3721,3722","1963","1047","922","1963","734","3721,3722","1963","3721,3722","334,335","60,73"];
        for ( const i of todoIndices ) {
            for ( const ref of JSON.parse(`[${arglistRefs[i]}]`) ) {
                todo.add(ref);
            }
        }
    }
}

if ( $hasRegexes$ ) {
    const scriptletFromRegexes = /* 9 */ [{"needle":"-embed.com","hn":"^moon(?:-[a-z0-9]+)?-embed\\.com$"},"70,71",{"needle":"moonfile-","hn":"^moonfile-[a-z0-9-]+\\.com$"},"70,71",{"needle":".","hn":"^[0-9a-z]{5,8}\\.(art|cfd|fun|icu|info|live|pro|sbs|world)$"},"70,71",{"needle":"-mkay.com","hn":"^moo-[a-z0-9]+(-[a-z0-9]+)*-mkay\\.com$"},"70,71",{"needle":"file-","hn":"^file-[a-z0-9]+(-[a-z0-9]+)*-(moon|embed)\\.com$"},"70,71",{"needle":"-moo.com","hn":"^fle-[a-z0-9]+(-[a-z0-9]+)*-moo\\.com$"},"70,71",{"needle":"filemoon-","hn":"^filemoon-[a-z0-9]+(?:-[a-z0-9]+)*\\.(?:com|xyz)$"},"70,71",{"needle":"tamilprint","hn":"(\\d{0,1})?tamilprint(\\d{1,2})?\\.[a-z]{3,7}"},"237,1794,2647",{"needle":".","hn":"^[0-9a-z]{5,12}\\.[a-z]{3}$","pn":"^\\/e\\/[0-9A-Za-z]{10,15}\\b"},"771"];
    const { hns, path } = scriptletGlobals.origins[0];
    for ( let i = 0, n = scriptletFromRegexes.length; i < n; i += 2 ) {
        const { needle, hn, pn } = scriptletFromRegexes[i+0];
        let rehn, repn;
        for ( const target of hns ) {
            if ( target.includes(needle) === false ) { continue; }
            if ( rehn === undefined ) { rehn = new RegExp(hn); }
            if ( rehn.test(target) === false ) { continue; }
            if ( pn && path ) {
                if ( repn === undefined ) { repn = new RegExp(pn); }
                if ( repn.test(path) === false ) { continue; }
            }
            for ( const ref of JSON.parse(`[${scriptletFromRegexes[i+1]}]`) ) {
                todo.add(ref);
            }
        }
    }
}

// Execute scriptlets
if ( todo.size && todo.has(0) === false ) {
    const arglists = /* 4209 */ ["","0,0,1,2","0,0,1,3","0,0,1,4","0,0,1,5","0,0,1,6","0,0,1,7","0,0,1,8","0,0,1,9","1,10,11,12","2,13,14,15,16","2,17,14,15,18","2,19,14,15,20","3,13,14,15,21","4,22,23,24","4,25,14,24","4,26,27,21","5,22,23,28","5,29,23,28","5,29,23,30","6,31,32","6,31,33","7,34","5,29,23,35","7,36","3,37,14,15,38","8,39,40,41","7,42","8,43,40,41","9,44,15,38","9,45,15,38","9,46,15,38","6,31,47","6,31,48","6,49,47","6,49,48","6,50,47","6,50,48","6,51,47","6,51,48","6,52,47","6,52,48","6,53,47","6,53,48","6,54,47","6,54,48","6,31,55","6,31,56","6,49,55","6,49,56","6,54,55","6,54,56","6,51,55","6,51,56","6,53,55","6,53,56","6,50,55","6,50,56","6,52,55","6,52,56","10","11,57,58","12,59,60","12,61,62","13,63","13,64,65","14,66,67","13,68,69","13,70","13,71","10,72","12,73,74","11,75,58","12,76,77","15,78,79","14,80,81","14,82,81","16,83,1,84,85,86","16,87,1,84,85,88","11,89,90","11,91,90","11,92,93","17,94","17,95","14,96","12,97,98","14,99","13,100","18,101,102,103","15,104,14,14,105,106","16,107,1,108,85,109","19,110,111","17,112","14,113","14,14,114","15,115,116","16,117,1,14,85,118","15,119,120","20,121,122,123,85,124","16,121,1,125,85,126","16,127,1,125,85,126","15,128,129,130","14,131","11,132,58","15,133,134","21,135,136,137","22,138,139","11,140,141","11,142,141","11,143,141","11,144,141","23,145,146","11,147,148","19,149,150","18,151,152,153,154,155","11,156,58","11,157,58","23,158,159","23,160,161","22,162,163","10,164","16,165,1,166,85,167","16,168,1,166,85,167","16,169,1,166,85,170","20,62,171,172","11,173,148","16,83,1,14,85,174","14,175","11,176,90","21,177,178,179","17,180","17,181","22,182,183","21,184,185,137","21,186,187,137","21,188,189,137","21,62,190,137","21,191,192,137","21,193,194,137","21,195,196,137","21,197,198,137","21,199,185,137","21,200,201,137","19,202,203","19,204,203","19,205,206","19,207,206","22,208,209","11,210,211","11,212,211","11,213,211","11,214,211","6,31,215","6,51,215","11,216,90","12,62,217","21,147,218,137,219","21,31,220,137,221","21,49,220,137,221","21,222,220,137,221","21,51,220,137,221","21,52,220,137,221","21,54,220,137,221","21,53,220,137,221","21,223,220,137,221","21,50,224,137,221","21,225,226,179","15,226","21,227,218,137","21,228,218,137","21,229,218,137","6,31,147","6,31,228","6,31,229","6,31,230","6,49,230","6,51,230","6,52,230","6,54,230","6,53,230","21,231,232,137","21,31,233,137","21,49,233,137","21,222,233,137","21,51,233,137","21,52,233,137","21,54,233,137","21,53,233,137","21,223,233,137","21,50,234,137","21,235,58,137","21,236,58,137","21,237,218,137","23,238,239","21,240,218,137","21,241,242,137","21,243,242,137","6,31,244","6,49,245","6,222,245","6,223,245","6,246,245","21,247,211,137,248","21,249,250,137,248","21,251,250,137,248","21,241,252,137","21,243,252,137","21,241,253,137","21,177,254,137","21,197,255,137","6,31,177","6,31,197","21,256,218,137","6,31,256","21,257,218,137","21,258,218,137","21,259,218,137","21,260,218,137","24,156","21,261,218,137,262","11,263,69","17,264","3,265,14,15,266","11,267,148","17,268","1,269","11,270,148","25,271,272","26,271,272","11,273,148","11,274,275","1,276,67","11,277,275","11,278,148","18,279,280","11,281,211","7,282","15,283","11,284,148","11,285,286","11,287,148","13,288","11,289,275","27","11,290,148","11,291,148","11,292,148","11,293,148","11,294,148","11,295,286","11,296,148","11,297,148","15,298","28,299","15,300","15,301","1,302,303","18,304,305","18,306,307,103","12,308","11,309,14","13,310","13,301","23,311,312","23,313,314","14,315,316","15,317","11,318,286","11,319,286","11,320,286","27,321,14,322","13,323","11,324,286","13,325","11,326,148","13,317","11,327,148","11,328,69","11,329,286","11,330,286","1,183,331,12","1,332,333,12","11,334,93","11,335,148","13,336","11,337,148","11,338,148","11,339,148","11,340,286","11,341,148","13,342","17,343","11,344,148","11,345,148","11,346,148","11,347,286","11,348,69","12,97,349","11,350,286","11,351,148","11,352,286","11,353,148","11,354,14","17,355","11,356,286","11,357,148","11,358,286","11,359,148","11,360,148","11,361,286","11,362,148","11,363,148","11,364,286","11,365,286","11,366,286","11,367,286","11,368,286","11,369,286","11,370,148","11,371,148","1,372,333","11,373,286","13,374","27,375,303","29","11,376,286","11,377,148","22,378,379","11,380,286","11,381,148","11,382,148","11,383,148","1,384,385","1,386,303","11,387,286","11,388,148","11,389,286","11,390,148","16,87,1,391,85,392","11,393,58","11,394,69","11,395,286","11,396,148","11,397,286","11,398,93","11,399,286","11,400,148","11,401,148","11,402,148","11,403,286","11,404,148","11,405,148","11,406,286","11,407,93","11,408,286","11,409,148","11,410,148","11,411,148","11,412,148","11,413,286","11,414,148","1,415,333,12","11,416,286","11,417,14","11,418,286","11,419,148","11,420,148","13,421","11,422,286","11,423,148","11,424,286","11,425,148","11,426,148","11,427,286","11,428,148","11,429,148","11,430,286","11,431,148","11,432,148","11,433,148","11,434,286","11,435,148","1,436,303,12","1,437,333,12","11,438,148","15,310","1,439,303,12","11,440,286","11,441,148","15,442","1,302,443,12","1,302,444,12","11,445,148","14,446","11,447,286","11,448,148","11,449,286","13,450","11,451,148","11,452,286","11,453,148","11,454,286","11,455,148","11,456,286","11,457,148","11,458,286","11,459,148","11,460,148","30,461,462","11,463,90","1,10,385,12","1,464,465,12","11,466,286","11,467,148","11,468,148","1,469,303,12","13,470","11,471,286","11,472,286","11,473,148","11,474,148","11,475,286","11,476,148","11,477,148","11,478,90","11,479,148","11,480,148","11,481,286","11,482,148","11,483,148","11,484,58","11,485,148","11,486,148","11,487,148","11,488,148","22,378,14,489,490","11,491,286","11,492,148","11,493,286","11,494,148","11,495,286","11,496,148","11,497,69","16,498,499,500,85,501","11,502,286","11,503,148","11,504,148","11,505,69","11,506,90","11,507,148","11,508,275","11,509,499","11,510,148","11,511,286","11,512,286","11,513,148","11,514,286","11,515,148","22,138,516,489,517","11,518,286","11,519,286","11,520,148","11,521,148","11,522,148","11,523,148","11,524,286","11,525,148","11,526,148","11,527,148","11,528,148","11,529,148","30,530,531","15,532","11,533,286","11,534,148","11,535,148","20,536,537,538","30,539,540,541,542","11,543,148","11,544,58","11,545,58","11,546,58","11,547,58","7,548","2,549,14,15,550","31,551,15,552","22,138,553","28,554,67","7,555,556","22,138,557","28,558,559","15,560","32","11,561,1","15,562","11,563,14","28,564","17,565","7,566","4,567,286,568","4,569,286,568","4,570,286,568","7,571,572","7,573","7,574","3,575,14,15,568","8,576,40,41","9,576,15,38","17,577","17,578","22,14,564","14,564","12,579","14,580","14,581","17,582","16,47,1,583,85,584","1,14,559","17,585","24,586","11,587,58","33","17,588","12,589","15,218","22,378,590","24,591","12,592,585","17,593","17,594","17,595","24,596","17,597","22,138,598","17,599","17,600","24,601","13,602","11,603,148","12,87,604","12,76,605","1,606,303","17,607","17,589","22,138,608","17,609","17,610","12,611,612","17,613","23,614,615","34","12,592,616","24,589","24,617","17,618","17,619","22,138,620","22,138,621","13,283","11,622,69","11,623,148","15,624","12,592,625","12,626,627","17,628","17,629","12,592,630","24,631","24,632","12,633,634","17,635","22,14,606","12,592,636","22,14,637","12,638,639","17,640","14,612","12,97,612","24,629","17,579","12,641,642","17,643","17,644","24,645","24,646","12,83,647","1,648,649","23,608,650","18,213","17,651","22,652,653","17,654","12,592,655","12,592,656","12,592,58","17,657","17,658","17,626","12,608,589","17,659","17,660","17,661","11,662,14","11,663,90","24,664","11,665,69","24,666","24,667","24,668","11,669,69","17,670","12,592,637","17,75","24,671","17,97","18,672,673,674","11,675,275","1","24,676","22,14,589","17,677","11,678,90","17,679","35","12,643","17,680","12,681,682","24,683","28,684","12,592,685","27,686","17,687","24,688","14,689","11,658,69","17,690","14,691","17,692","11,693,148","11,694,69","24,695","22,378,696","22,697,698","12,97,699","24,700","12,76,701","11,57,275","11,702,14","11,703,14","11,704,499","22,705","14,706","17,707","14,708,709","11,710,69","17,711","22,14,712","12,592,713","11,714,14","17,715","23,565,716","22,138,717","36,718","22,719","23,97,720","14,721,155","11,722,148","17,723","11,724,148","11,725,211","23,87,726","1,727,728","1,729,155,12","11,730,69","14,731,1","11,732,148","11,59,211","17,733","11,113,90","12,734,616","11,735,69","12,641,736","24,737","11,738,141","22,14,739","17,740","14,741,155","14,742,743","17,744","12,62,627","11,745,69","12,97,746","28,606","22,14,747","17,748","24,749","11,750,90","17,751","12,752","17,753","17,754","37,755","17,756","17,757","17,758","11,759,148","17,57","12,83,58","11,760,148","24,761","1,762","27,763","14,87,333","17,764","17,765","17,766","12,638,767","24,768","24,769","11,770,90","14,771,772","11,773,69","11,774,90","27,775,776","12,607,113","22,138,777","27,778,709","24,779","24,643","17,780","22,378,781","17,782","11,783,90","22,138,709","12,145,698","12,62","17,784","12,785,786","22,138,564","12,641,787","17,788","11,789,90","17,735","14,145,155","12,626,62","17,790","24,791","14,151","17,666","37,643","11,792,14","14,638,1","22,793,794","22,14,795","12,641,687","12,687,796","17,797","17,798","17,799","11,800,69","11,57,148","14,771,709","17,801","22,138,771","22,802,803","12,804,213","24,805","18,806,807","14,808,333","12,809,810","11,811,90","10,747","17,113","12,812","22,14,813","17,814","11,681,69","22,815,816","24,817","14,818,819","12,735","12,611,820","15,821","12,822,823","14,824,709","22,138,825","12,592,826","11,579,69","14,827","22,14,828","14,828","22,829,14,489,830","12,592,581","24,75","14,831,385","22,832,833","14,834,67","12,611,87","14,835,709","10,836","12,641,837","10,838","11,839,286","11,840,14","17,841","24,842","12,83,113","11,843,148","17,844","27,845,709","17,846","11,847,90","13,848","14,849","1,850,303,322","11,113,148","11,851,14","7,303,852","10,14,316","12,47,62","12,687","24,853","13,854","11,855,58","12,592,856","11,857,90","11,658,148","17,858","14,824,859","14,860","17,861","22,832,862","17,863","13,864","11,865,148","17,866","12,608,687","22,867,868","11,869,69","10,870","12,626,871","17,591","15,872","11,873,90","17,874","12,83,875","13,876","11,877,148","22,14,878","12,62,879","24,880","14,881,385","12,592,882","17,883","27,14,884","17,885","27,14,14,1","14,886","12,83,887","13,888","12,592,889","17,890","23,837,891","22,652,892","22,832,893","12,894,895","17,896","22,652,606","12,611,897","17,898","24,899","14,606,709","17,900","12,638,97","24,687","18,901,902","12,903","12,62,626","12,608","12,498,904","24,627","18,905,906","17,907","17,837","28,908,155","14,386,909","12,592,910","17,911","11,687,211","17,912","11,913,69","17,695","17,914","24,915","18,916,917","27,918,303","11,919,90","11,920,148","22,378,921","14,922,67","12,695","22,138,923","12,924","11,925,58","17,926","12,592,589","22,138,927","13,928","24,919","14,929,1","27,930","12,83,931","12,932,933","11,934,90","17,935","17,936","17,937","14,938,155","24,939","14,940","28,941,155","24,942","14,606","11,943,90","10,944,316","12,83,945","24,946","11,62,148","22,14,947","17,948","11,949,148","14,950,499","11,951,148","12,83,386","11,952,148","13,872","22,832,953","12,633,627","12,498,954","17,955","1,956,649","17,957","17,749","12,592,958","11,113,499","11,959,499","14,960","18,961","24,962","7,963,964","12,965,892","14,592","14,966,155","24,753","24,967","14,922","12,83,968","11,969,1","11,386,69","24,970","22,378,971","17,972","12,973,755","11,974,69","24,975","14,564,1","22,14,976","14,977","12,641,978","11,654,499","12,611,979","12,611,980","24,981","12,894,979","12,76,982","17,983","23,633,984","14,985,986","28,987","18,806,988","24,989","12,97,990","14,560","12,641,991","22,378,606","11,992,90","15,283,872","17,949","14,993,67","17,994","17,995","17,996","14,637","17,997","24,998","11,999,275","12,1000","12,608,213","17,1001","11,1002,69","23,1003,650","11,1004,14","11,1005,58","11,654,90","14,922,559","12,83,1006","11,1007,69","12,83,1008","12,83,1009","14,1010,155","17,1011","24,1012","12,592,1013","12,592,1014","12,592,1006","14,1007","12,83,1015","12,592,1016","12,83,1017","24,1018","15,386","15,301,129,130","14,211,649","22,138,1019","22,138,1020","12,638,771","14,824,465","14,1021,385","27,969","11,1022,1","17,1023","14,1024,465","14,824,331","22,378,868","10,1025","24,626","17,1026","11,1027,90","12,592,113","15,1028","14,1029","22,1030,1031","14,1032","11,1033,148","12,592,1034","14,824,155","12,97,1035","12,633,62","11,1036,69","24,1037","12,804,699","24,1038","11,1039,90","11,75,148","11,1040,148","14,837,465","14,616","24,1041","14,1042","11,1043,148","14,1044,709","11,1045,69","24,1039","22,138,1046","28,824,333","17,1047","17,1048","22,1049,1050","24,1051","17,1052","23,97,650","18,213,1053","1,721","24,1054","11,1055,69","12,614,879","12,592,1056","28,1057,1058","11,1059,14","17,627","12,592,1060","11,1018,69","11,1061,69","14,1062","13,386","14,1063","12,932,378","12,83,1064","12,299,810","17,1065","10,1066,1","11,1067,69","11,809,69","27,763,303","11,1068,90","22,652,1069","14,1070,776","11,1071,90","14,1072","1,14,14,322","14,1073,67","14,1074,559","22,378,183","17,701","11,1075,1","11,939,148","17,1076","27,762","14,1077","27,14,14,322","11,1078,1","22,378,747","17,1079","17,1080","12,75","12,592,1081","10,1082","17,633","12,1083,349","12,1084,878","27,1085,155","24,1086","22,1087,878","11,1088,148","12,73,1006","11,1089,1","22,378,1090","10,113,499,1091","15,1092","22,378","11,1093,90","12,1094","12,1095","12,212","12,1096","22,832,1097","17,1098","14,1099,499","10,1100","12,962","17,1101","10,1102","11,1103,148","17,1104","24,1105","17,1106","14,1107","11,1108,148","28,1109,155","22,867,1110","11,1111,90","17,340","12,641,892","12,837,1112","24,1113","11,637,90","17,1114","11,1115,90","23,62,650","17,1012","14,1116","12,83,1117","12,62,749","12,1118,606","13,1119","13,1120","14,1064,709","23,76,650","14,795","17,1121","22,832,1122","14,1122","12,592,887","14,1003,155","11,1123,1","11,1124,69","11,1125,69","11,1126,90","14,113,1127","22,1128","17,1129","14,1130","14,211","12,97,1131","12,611,1132","17,1133","17,1134","17,1135","12,1084,795","24,1136","11,1137,141","17,1138","12,97,1139","12,76,1140","17,1141","11,1142,69","11,1143,69","38","11,1144,211","23,83,1145","11,1146,69","11,1147,90","1,721,155,12","24,1148","17,892","17,1149","25,1150,1151,1152","14,564,743","12,83,1153","12,97,1154","12,83,1155","24,1156","17,1017","12,932,771","10,218,499","17,1157","18,806,1158","17,1159","22,218,878","28,1160,155","14,1161","12,498,60","17,1162","11,1163,90","11,1164,90","14,1165","17,676","17,1166","22,138,1167","22,1168,606","17,1169","11,1170,69","12,647,902","17,1171","17,1172","11,1135,148","17,1173","37,1174","17,1175","24,1176","11,1177,69","17,1178","24,1179","24,1180","11,1181,499","37,386","18,1182,1183","12,947,982","12,1131,982","24,1184","11,75,90","17,1185","24,1186","14,1187","11,1188,69","12,687,806","17,1189","12,1190","12,932,1191","11,1192,275","12,804,1193","12,73,1194","14,1195","15,1196","12,641,58","14,1197","24,1198","24,1199","24,1200","12,592,978","17,1201","12,83,1202","10,1203,316,1091","24,113","22,867,781","11,1204,69","24,1205","22,1206,1207","12,592,1208","14,824","17,1209","7,1210","28,1211","12,73,1212","17,1213","12,97,712","17,1214","11,1215,69","14,978","23,553,1216","14,1217","17,1218","14,1219","14,1220,709","15,1221","11,1059,58","12,675","22,14,1222","17,919","18,1223","17,1224","12,749,701","12,1225","15,1226","17,1227","14,1228","11,1229,14","22,1049","11,375,69","24,1230","14,1231","28,1231","22,378,1232","12,1233","12,97,1234","22,14,616","17,1235","28,674,859","28,1236","11,1237,58","22,1238,794","12,644,1239","22,138,1193","12,83,1240","14,1241","11,1242,69","24,1243","14,1244","14,14,499","22,14,1245","11,601,69","14,58","17,894","14,1018,499","12,592,1246","24,1020","12,592,1247","12,641,1214","14,919","11,1248,14","17,1249","11,1250,148","17,1251","12,641,113","27,1252","1,1252","17,1253","12,633,1254","14,771","22,14,1255","11,75,69","12,1003,1212","12,641,1107","27,1256","11,1257,1","14,1258","13,301,129","17,1259","14,1260,709","28,878","28,887","17,1261","7,1262","27,14,303,1","11,658,275","14,1099","22,378,892","12,592,611","12,83,1263","12,592,386","12,641,887","12,592,1264","17,1265","12,76,795","12,592,73","11,1266,69","13,1267","11,1268,286","13,1269","11,1270,90","23,1271,1272","4,1273,1274,1272","7,1275","11,1276,58","11,1277,90","11,1278,148","25,1279,1280","22,1281","7,555,1282","14,1283,772","12,1284","12,611,1285","22,1168,1208","17,1286","12,592,1287","14,1288,1","22,138,58","11,1289,90","22,832,1189","11,1290,286","14,1291","22,832,687","12,592,1292","12,83,1293","11,1294,69","11,560,211","12,97,113","13,1295","14,1296,1","17,1180","28,1160","28,902","22,1297","17,1298","12,592,687","17,1299","11,1300,90","14,731,986","11,1301,69","11,1302,69","10,1303","12,210,892","39","24,1304","12,973,978","12,592,1305","17,608","18,1306","37,860","22,378,1307","17,1170","12,592,1308","12,76,627","12,592,608","22,378,14,489,1309","14,1310","13,560","11,1311,148","17,1312","11,1313,69","12,949","12,1314","18,806,1315","18,806,1316","18,806,1317","12,76,1318","17,1319","17,1320","12,633,1321","22,14,581","22,956,698","14,1322","23,1001,1323","11,1324,211","14,878","12,145,469","17,1325","17,1326","18,961,1327","12,638,933","14,1328,67","12,87,1329","12,592,1330","22,14,386","17,1228","12,592,1331","24,1332","22,378,1333","11,1334,69","14,1247","17,999","22,138,1335","28,560","11,1336,69","14,1337,155","15,1338","11,1339,90","12,592,1258","12,641,1258","14,1337","22,138,1340","11,1341,69","11,1342,69","12,608,113","11,1343,90","17,1344","17,1345","17,1346","12,97,1347","17,1348","11,1349,211","12,638,1350","12,641,378","11,1351,69","12,627,615","14,924","22,14,687","14,1352","10,1353","14,1354","27,778,303,12","17,1243","11,1355,211","11,560,275","11,1356,58","17,1357","10,1358","14,1359","14,810","27,1360","11,75,211","22,832,978","11,1361,499","17,1362","17,647","11,1363,90","17,1364","17,1365","12,62,606","14,1017","17,1366","11,1244,90","7,1367","22,1368,1369","14,1370,1","14,386","12,592,1371","22,1372,1373","22,832,919","23,749,650","1,14,559,1","17,617","17,1374","11,1375,69","17,1376","10,1377","18,1378,1379","12,638,1258","12,638,1380","12,638,636","12,932,919","28,1042","11,1067,90","24,1381","11,1382,58","30,1383,1384,1385,1386","17,1387","27,956,303,322","14,1017,709","16,1283,1,1388,85,1283","11,1389,275","30,565,1390","27,845,303,322","11,1391,1","1,1392,303,12","27,1393,303,12","27,1394,303,322","1,1395,303,322","17,1381","27,956,303,12","22,1396","22,924,1397","27,1398,303,322","37,1399","7,1400","1,1401,303","11,1402,69","12,638,1403","12,670,764","12,608,560","7,1404","7,1405","7,1406","37,1407","27,1408,303,12","14,1409","15,1410","12,1411,1412","14,1413","15,301,14,1414","11,1415,275","12,1411,1042","15,1416","22,138,1417","12,638,1412","12,638,386","10,1418","11,1419,69","17,1420","18,1421,1422","18,1421,1423,103","18,1424,1425","22,924,1426","15,1427","27,930,303,12","17,1095","23,87,1428","14,1429,1430","16,83,1,1431,85,1432","16,83,1,1433,85,1432","16,932,1,1434,85,1435","16,1436,1,1434,85,1437","27,1394,303,12","1,1438,303,12","27,845,303,12","22,832,813","14,1292","17,1439","15,1440,14,1414","11,1441,141","21,32,1442,137","22,378,1443","22,1444","30,1445,1446","11,1441,148","22,138,1447","18,806,1448","22,832,1449","22,832,922","14,606,67","24,1450","18,1378,14,103","10,1451","11,900,58","1,1452","11,1453,90","11,1454,148","11,1096,148","22,1455,781","22,1435,1456","20,627,1457,90","24,1411","23,565,1458","17,1459","27,1394,155,12","27,1394,1460,12","12,97,1449","17,212","27,1123,303,12","11,1461,69","22,1462,1463","11,1017,1464","37,564","17,1465","15,1466,1467","27,956,303","1,956,303","22,138,1468","21,1469,1470,179","17,1471","18,213,1472","37,1069","23,83,919","10,14,1127","1,956,303,12","23,32,1473","11,1474,141","22,378,1475","1,1208,303","37,1476","22,832,1477","22,378,1478","22,378,14,489,1479","17,1417","17,1480","15,1481","13,1482","37,560","15,1483","10,1484","27,14,303,322","1,14,303,322","11,1485,211","12,47,1486","22,378,1487","30,1488,1489","11,1490,286","14,1491","16,83,1,84,85,1492","15,1493","14,1494","12,145,1495","22,832,1496","22,378,97","11,1497,58","22,832,589","15,1498","15,1499","27,778","11,1500,69","18,806,1501,103","22,378,1502","27,778,155,12","22,924","1,14,743","12,611,1076","23,804,919","11,1503,1386","12,62,1504","14,922,333","27,778,155","1,721,155","12,32,73","15,854","28,1418","12,611,1505","12,47,1131","22,378,589","22,378,1506","40,1507,15,1508","16,1509,1386,1510","22,378,1511","22,378,179","8,1512","8,1513","15,1514","18,1424,1515","22,378,712","22,378,1193","10,1516","17,62","12,62,1517","12,812,1518","11,1519,69","17,1520","11,1521,14","10,1522","22,378,1523","22,378,1524","28,1525","12,97,919","23,83,1526","3,1527,14,15,1528","10,1529","13,1226,129","10,14,316,1091","27,1530,303","16,87,1,1531,85,1532","16,145,1,1531,85,1533","16,83,1,1534,85,1535","15,1536","14,1537,772","21,973,1538","18,1539,1540,674,154,316","18,1541,1388,674","27,845","15,1542","11,1543,499","10,1544","30,1445,1545","14,1546","27,1547,303","14,1283","22,1435","16,83,1,1548,85,1549","22,1550,1551,489,1552","41,699,1553","12,1554,1555","12,1556,1555","23,932,1557","23,1558,1557","11,1559,148","11,1560,148","22,378,1561","10,1562","11,1563,69","11,1564,69","15,1565","15,1566","11,1415,141","10,1567,1568,1091","22,378,1569,489,1570","22,14,1571","22,378,1572","24,213","24,214","19,1573,1574","21,202,1575,179","6,1576","21,31,1577,137","21,49,1577,137","11,1578,69","11,1579,90","11,1580,148","22,1581,1582","22,1583,1571","6,51","19,1573,150","19,202,1584","19,204,1584","6,49,1585","22,182,14,489,1552","1,14,303,1586","13,1587","12,1588,1589","14,1011","27,1590,303,1591","1,1208,303,1591","22,832,1592","12,97,1592","22,138,1593","12,97,1594","14,315","11,1595,148","14,332,316","11,1596,90","14,1597","17,1598","23,76,990","23,73,1599","23,73,1600","23,73,1601","12,611,1602","11,1603,286","11,1604,148","12,1605","7,1606","20,62,122,14,85,1607","22,378,698","12,62,1608","12,1609,1608","20,62,122,14,85,1610","24,949","22,14,698","12,592,698","11,589,58","12,61,1611","22,14,1612","12,611,746","12,1613,746","12,97,1614","12,97,1615","22,138,1616","12,97,1617","14,1617","11,1618,148","12,97,746,1619","21,177,1620,179,1621","12,97,1622","37,746","12,670,1623","17,1624","10,1625","17,1626","22,14,696","14,1627","23,97,1628","17,1629","24,1630","12,764,643","28,218","11,1631,58","14,1193","24,1632","14,1195,709","42,1633,1634","12,76,1635","12,47,349","12,165,349","22,14,349","12,76,349","12,633,1636","23,73,1637","12,47,1611","12,1638,349","23,553,1639","12,1588,1640","17,1641","17,1642","12,1611,47","12,1611,349","12,1118,60","12,626,1643","23,73,1644","12,76,1645","13,1646","40,1647,15,1648","40,1649,15,1648","40,1650,15,1648","23,701,1651","12,61,62,1619","22,832,616","21,177,1620,179,1652","12,1653,1654","12,59,1655,1619","12,638,1162","11,1656,69","12,1638,1657","23,687,1658","12,32,60","12,638,1659","22,867,1660","14,1661","10,1662","7,1663","11,1664,93","14,1665","23,804,1666","22,1667,10,489,1570","11,1668,69","11,1669,1670","11,1671,148","22,138,1672","22,378,1672","27,1394","10,1673","11,1674,90","22,14,1675","14,639,709","37,1676","12,97,1676","37,1677","22,138,1042","23,145,1678","17,1679","21,973,1538,179","14,1680","24,1681","12,1261,1107","12,1261,1107,1619","12,633,1107,1619","22,138,1682","14,615","14,1683","15,1684,129,1467","13,1684,129","22,832,1685","11,1686,90","12,97,1687","11,1687,148","43,1688","43,1689","11,1690,58,1385,1691","11,1692,69","8,1693","8,1694","12,97,1695,1619","11,1696,69","22,829,1258","12,1687","11,1697","41,699,1698","22,1699","11,1700,58","23,626,1701","22,829,1702","22,138,1702","14,1702","2,386,14,15,1703","11,1704,69","8,1705","43,1706","43,1707","43,1708","15,1709","14,1710","14,1711","14,1712","16,231,499,14,85,1713","18,990,1714,153,154,316","11,1715,148","16,195,1,1716,85,1717","8,1718","11,1719,69","11,1720,148","11,1721,148","7,1722","37,1723","41,699,1717","11,1724,69","11,1725,69","37,1726","14,10,67","16,83,1,1727,85,1728","21,231,1729,137","22,138,1710","12,97,1730","12,97,1731","11,1218,148","7,1732","21,1733,1729,137,650","8,1734,40,1735","11,1736,499","11,1737,90","11,1737,90,1385,1691","11,1738,90","11,1738,90,1385,1691","11,1739,90","11,1739,90,1385,1691","11,1740,90","11,1740,90,1385,1691","44,1741,15,1742","44,1743,15,1742","41,699,1744","41,699,1745","7,1746","11,1747,58","11,1748,69","31,1749,15,1750","11,1751,148","11,1752,69","11,1753,58","43,1754","11,1755,58","8,1756,40,1757","31,1756,15,1758","43,1759","12,1760,1761,1619","12,687,1762","11,1763,90","27,1764,303,12","11,1765,275","17,1766","24,1767","43,1768","18,151,1769","11,1770,211","20,1771,1772,14,85,891","23,204,606","11,963,93","10,14,499","30,1773,1774","11,1775,499","23,97,1776","12,97,1064","22,138,1777","11,1778,1","12,592,633","37,299","1,1779,303,12","12,638,1655","28,113","18,961,1780","1,845","12,647,1781","12,97,1782","7,1783","43,1784","23,97,1785","22,378,1786","12,1787","17,1788","22,1789","18,1790,1791,153,154,316","23,97,1792","45,1793,1794,1795,1796,1797","45,1793,1794,1798,1796,1797","12,97,1799","15,283,1800","15,1801","15,1646","22,832,564","22,1455","2,1802,14,15,1803","22,832,1804","2,1805,14,1806","2,1805,14,15,1806","11,1807,69","11,1808,69","2,1802,14,15,1809","11,1810,14","12,1811","12,210,1812","22,1667,1813","11,1814,286","11,1815,286","12,932,1816","2,1817,14,15,1818","2,1819,14,15,1820","15,1821","28,581","11,1822,90","11,1823,90","43,1824","12,1825,922","7,1826","3,1827,14,15,1828","42,1829,1830","16,145,1,1831,85,1832","7,1833","4,1834,14,1835","22,378,1836","12,932,616","46,1837,15,1838","8,1839","25,1840,1841","16,87,1,14,85,1842","14,1843","11,1844,90","11,1845,58","22,378,1846,489,1388","11,1847,69","14,14,986","13,1848","22,138,726","14,1849","16,83,1,1850,85,1851","15,1852","14,1853","22,378,877","14,877","22,138,1854","22,14,1855","22,832,1856","11,1857,69","14,1858","11,1859,90","22,832,1099","7,1860,1861","47,1862,14,1863","3,386,1864,15,1865","7,1866","7,1867","48,1868,1869","10,1870","12,611,113","22,14,1871","12,1872,1099","12,932,1873","16,973,1,1874","18,151,1875,103","14,1876","28,1877","14,1878","24,1879","24,1880","14,741","22,378,1871","12,97,1881","12,1084,565","10,1882","23,611,608","22,1883,1884","30,1885,1886","11,1887,90","11,1344,58","22,138,1283","11,1888,69","3,1889,14,15,1890","23,97,1891","10,747,499,1091","14,1854","7,1892","22,832,606","16,117,1893,1894,85,1895","10,1896","22,378,611","22,378,1897,489,1898","19,149,1899","22,378,1900","22,378,1076","11,1901,275","14,1902","11,1903,90","12,641,553","12,638,978","11,1904,90","17,1905","12,83,1906","17,1907","27,1908","1,1909","14,1910","28,1910","11,1911,211","14,922,155","22,138,1912","14,1913","14,1012","14,1914,1","12,83,560","12,627,1915","14,641","22,652,1916","12,804,887","12,592,1917","12,498,701","14,1020","14,218","22,832,1918","12,633,1919","11,1920,286","11,1921,69","12,1588,1922","11,1923,499","11,1924,90","11,1925,90","12,97,634","11,1926,211","12,592,1927","17,1928","11,1929,90","11,1930,90","14,1018","17,1917","17,1931","17,1932","17,1933","12,923,73","11,1934,1","11,1935,90","14,1936","14,1937","12,592,1337","37,978","14,1938","12,592,1939","23,592,1639","11,1940,211","12,894,647","23,1941,1942","23,97,1943","22,138,699","37,1944","12,592,1945","12,1084,1946","12,592,1947","11,1948,148","11,1949,148","15,892","24,1950","10,1951","30,1952,1953","14,1954","12,608,564","12,83,1955","12,973,1956","14,1957","11,1958,141","14,1305,155","17,1959","22,14,1960","11,1961,58","11,1962,148","27,845,303","14,1344","12,87,564","22,138,1153","17,1955","12,592,1963","12,701,1964","11,1965,90","22,14,1966","17,1967","11,1968,286","11,1969,69","11,1970,499","11,1971,286","11,1972,286","11,1973,499","7,1974","11,1975,148","17,1976","22,832,113","37,828","11,1977,69","11,1978,58","14,1881,986","11,1979,148","28,860","11,1048,90","13,1980","24,1981","14,1982","17,1983","14,1984","14,1985","14,1986","12,608,1987","11,1988,141","27,1989","24,1990","11,778,1","12,592,1991","23,76,1020","11,1992,148","14,1993","14,1994","11,626,148","17,1995","12,932,1996","12,608,1997","11,1998,14","17,1045","14,1884","14,1999","17,2000","17,2001","17,1131","12,76,1357","22,14,2002","14,936","14,2003,986","14,2004,67","14,2005,155","17,1242","23,73,2006","7,2007","14,1881","22,829","18,806,2008","14,2009","14,2010,155","22,138,2011","14,2012","18,213,2013,103","11,2014,148","14,2015","37,581","17,2016","12,617","1,2017,2018","10,2019","11,149,148","22,832,2020","18,2021,2022","17,2023","14,2024","12,1113,2025","7,2026","22,378,1612","27,2027,155,12","11,2028,14","7,2029","7,2030","47,2031,14,1863","47,2032,14,1863","7,2033","3,2034,14,15,2035","11,2036,148","11,2037,69","14,2038","17,2039","27,14,14,2040","1,14,2041,1","28,1881","22,832,1292","18,806,2042,103","14,2043,559","11,1753,148","12,2044","22,832,2045","12,83,1388","22,14,2046","17,2047","18,213,2048","10,2049,499","12,62,2050","17,2051","22,2052","17,2053","17,580","11,2054,90","11,2055,148","11,2056,69","14,2057","12,2058","12,592,2059","24,1766","37,616","22,2060,627","14,2061,819","11,2062,69","11,2063,69","24,1856","17,2064","12,2065,2066","17,2067","17,1825","17,2068","12,633,2069","11,2070,58","12,498,2071","12,2072","24,681","14,172","13,2073","30,2074,2075","30,2076,2077","11,2078,90","11,2079,90","23,611,919","11,564,1","17,2080","28,2081,155","24,2082","12,2083","11,2084,90","11,2085,90","12,641,386","12,804,447","1,2086,2087","11,2088,148","24,2089","22,1883","22,14,2090","11,1169,69","12,608,32","28,83,559","23,641,1107","7,2091","12,97,2092","11,2093,14","11,2094,1","22,378,1314","14,32","23,47,2095","12,76,755","15,2096","12,83,919","22,138,1000","12,641,1293","14,2097","15,2098","22,832,2099","11,2100,148","11,2101,58","11,2102,58","23,1076,650","17,750","12,592,1910","20,62,2103,2104","7,2105","15,2106,14,2107","23,949,2108","18,2109,2110","12,97,1956","22,2111,2112","27,2113","22,924,183","22,924,2114","12,627,878","11,2115,69","11,2116,148","12,641,1006","48,2117,2118","7,2119,2120","47,2121,14,2122","15,2123","12,633,615","14,2124","23,894,14","17,147","14,2125","17,954","23,894,2126","17,2127","27,606","23,1003,608","22,832,878","14,2128","27,2129","12,627,62","17,1007","17,2130","24,2131","11,2132,148","11,2133,499","11,2134,14","13,2135","15,2135","14,14,385","17,1767","12,932,1292","12,837,2136","22,1168,58","12,2137","27,2138","22,2139,2140","18,806,2141","1,2142","12,32,2143","12,83,2144","13,2145","12,932,560","27,2146","27,2147","18,1424,2148","12,592,731","22,1168,726","22,378,2149","1,2150,385","12,32,2151","17,2152","18,1182,2153,2154","13,283,129","31,2155,15,2156","2,2157,14,15,2156","7,2158","27,2159","28,2160","27,2161","12,97,2162","11,1312,148","14,2163","27,2164","15,2165","47,2166,14,1863","12,83,2167","15,2168","17,47","27,1989,2169,2170","7,2171","17,2172","12,894,643","11,151,148","12,97,2173","23,76,615","11,1970,2174","11,2175,58","14,1068","12,97,2176","23,97,2177","12,614,755","11,2178,1","22,2060,2179","14,2180","22,378,1387","2,2181,14,15,2182","27,2183","27,1123,303","14,2184","23,949","14,1226","22,138,1011","22,1168,2185","17,2186","17,683","27,2187","12,592,560","10,2188","15,2189","18,2190,2191,103","26,283,2192","11,2193,286","11,2194,148","14,2195","28,2196","15,2197","12,83,2198","23,2199,2200","23,76,14","11,2201,90","23,73,2095","27,2202","23,592,650","17,2203","13,2204","14,2205","11,2147,1","23,611,386","23,73,650","11,2206,275","17,2131","11,2207,499","12,97,564","12,638,615","23,2208,2209","12,2210","23,2211,553","10,2212","1,2213,2018","23,614,891","1,172,303","11,2214,148","14,2215,333","23,32,650","18,213,2216","13,218","12,1261","10,218,1","15,1954","12,83,1118","12,83,607","11,2217,148","15,330","14,2218","12,592,32","12,83,726","13,2219","22,138,2220","17,681","24,1261","22,138,2221","13,2222","12,608,902","12,97,2223","23,1154,608","17,33","23,97,990","14,2224","13,1954","12,804,2225","18,806,2226,103","18,2227,2228,103","13,2229","18,1424,917","27,845,14,322","11,2230,93","18,1424,2231","12,592,2232","1,2233,333","22,138,698","12,87,606","17,2234","22,378,2235","11,2236,69","1,2237,303","1,2238,303","11,2239,1","12,2240","12,647","23,32,891","17,2241","12,83,978","22,829,2242","15,2243","13,2244","12,611,2245","1,2246,303","11,2247,148","11,2248,69","14,2249","25,283,542,1467","22,832,1853","22,14,2250","12,1084,860","22,1168","17,2251","12,2252","12,73,1099","12,641,2198","11,2253,90","11,2254,90","22,14,2255","1,2256,331,322","11,2257,69","11,2258,14","22,1281,14,489,2259","28,2260","23,76,606","11,2261,286","11,2262,69","27,2263","37,113","12,638,892","14,2264","1,778","12,2265","12,76,633","7,386","48,2266,2267","1,2268,155,12","15,283,129,130","15,2269","14,2270","22,138,2271","18,214,2272,103","11,2273,148","23,608,2274","15,2275","1,581,649","17,2276","24,2277","7,2278","12,592,2279","17,2280","14,2281","23,97,2282","27,2283","11,2284,90","12,299,2285","12,592,919","14,2286","27,2215","11,386,58","11,1114,58","17,2287","12,947,634","12,641,2163","12,97,2288","14,2289","12,633,1107","11,75,141","11,2290,58","15,2291","13,2292","11,2293,499","17,2294","17,2295","24,2296","14,2297","11,1045,148","12,973,627","22,832,62","10,2298","22,2299,2179","12,932,2300","11,2301,148","14,2302","11,2303,58","11,2304,69","10,2305","28,386","17,2306","12,592,2307","17,2308","1,2309,303","24,2310","17,2311","28,2312","18,213,14,103","24,2313","22,564","11,2314,69","17,2315","12,83,771","12,97,2316","27,2317","12,647,2318","14,824,2319","1,1462,333","12,633,755","11,2320,69","17,2321","13,2322","22,378,2323","13,1451","17,1341","15,2324","17,2325","17,553","14,806","23,614,2326","17,2327","17,2328","12,1638,892","17,2329","37,892","12,76,2330","12,894,2331","12,498,1140","12,83,1042","23,97,1639","17,2332","17,2333","12,592,2334","12,97,589","27,2335","12,2336,810","11,2337,69","12,2338","14,2339","37,919","13,1684","12,592,1518","23,97,2340","14,2341","12,2342,113","17,2343","11,2344,69","15,2345","16,2346,499,14,85,2347","15,560,2348","12,2349","11,2350,90","11,2351,148","1,2352,709","18,806,2353,103","22,832,1994","7,2354","12,2355,1218","14,211,316","27,1123","24,977","11,2356,275","12,2357","22,378,2358","11,892,58","12,97,978","40,2359,15,2360","40,2361,15,2360","14,14,67","14,712","1,10,333","40,2362,15,2363","40,2364,15,2363","15,2365","16,2366,1,148,85,712","11,2263,1","17,2313","24,1976","12,83,2367","11,210,14","11,2368,69","7,2369","2,2033,14,15,2370","2,2371,2372,15,2370","47,2373,14,2374","47,2375,14,2376","12,47,2377","22,378,2378","22,138,113","13,1410","13,2379","22,14,76","22,832,2380","11,2381,1","13,2382","17,2383","12,62,2384","14,767","28,2385","12,592,2386","12,97,1193","18,806,2387","14,2215","11,2388,1","27,778,303,322","14,2389","14,2390,385","10,2391","12,2294","11,2392,69","11,2393,1","7,2394","23,954","15,2395","18,2396,2397","18,2396,2398","18,2396,2399","18,2396,2400","22,138,701","22,138,636","22,14,1020","28,2401","22,14,2401","22,14,2402","11,2403,58","24,2404","23,592,2405","11,2383,93","11,2406,148","15,2407","7,2408","7,2409","14,2410","11,2411,1","12,2412,892","22,14,1247","37,2413","16,87,1,148,85,113","14,922,385","15,2414","11,2415,148","11,999,148","28,1292","11,2416,148","14,2417","11,2418,90","12,1017","15,2419","11,2420,90","24,2421","14,278","11,2422,93","22,378,2423","11,2424,69","11,2425,148","11,2426,90","1,2427,331","24,2428","22,924,1001","17,2429","16,117,1,2430,85,2431","11,2432,69","27,969,14,322","13,2433","14,2005","12,2434","17,1449","22,832,2435","11,2436,2437","18,151,2438,103","18,806,2439,103","15,2440","15,2441","12,641,1247","14,2442","14,378","12,894,73","5,2443,2444,2445","14,2446","11,2447,69","43,2448","14,2449","14,2450","10,2451","23,97,2452","22,14,2453","12,592,2454","28,2455","12,592,1076","14,589","14,2456","14,2457","12,641,278","15,2458","11,930,1","11,2459,148","21,973,2460","23,932,2209","23,1905,650","23,165,919","7,2461","7,2462","12,670","14,2463","7,2464","37,2465","12,1976","14,2466","12,97,2467","48,2468,2469","12,1611,2125","11,2470,90","11,2471,90","10,2472","27,2473","17,2474","37,633","11,2475,69","12,62,2476","1,2477,2478,12","14,1292,986","11,2479,90","11,2480,69","15,2481","11,1068,148","7,2482","15,2483","24,955","22,832,2484","11,2485,93","22,832,283","11,2486,90","17,2487","37,1258","14,1287,819","11,2488,58","11,2489,58","11,2490,58","17,2491","14,2492","17,2493","23,2494,2495","11,2496,148","11,2497,148","17,2498","27,2499","0,2500,1,2501","1,2502,303","27,2503,303","14,2504","12,97,616","11,2505,90","22,138,892","24,2506","24,2507","7,2508","24,2294","12,592,658","14,2509","14,1292,2510","17,2511","27,2512,303,12","44,2513,15,2514","14,578","23,62,2515","14,2516","11,2517,148","16,97,1,2518,85,2519","12,97,378","11,2474,148","22,832,2520","11,2521,69","23,87,2522","12,633,32","22,378,2523","10,2524","14,2525","18,213,2526,674","10,2527","18,608,2528","14,755","23,611,2529","17,2530","18,213,2531","22,1168,2532","14,2533","11,2534,93","22,832,2535","14,2536","14,1289","14,2537","22,138,1258","23,62,973","14,2538","14,2539","11,2540,1","11,2541,69","14,639","12,932,2542","23,191,2543","17,2544","24,733","11,936,69","24,2545","11,2546,2319","27,606,303,12","12,2547,564","23,2548,2549","22,138,83","28,990","11,975,148","23,1076,2550","14,2551","12,638,1264","17,1491","14,2552","24,2553","24,2554","18,806,2555","7,2556","8,2557","30,565,2558","11,2559,69","30,2560,2561","21,2346,2562","27,845,155,12","11,2563,58","11,2564,58","11,2565,58","1,1877,303","13,2566","11,2567,499","11,2568,499","14,2569","12,1084,592","14,726","23,97,919","18,213,2570","11,2571,1","24,2572","10,2573,499","22,832,2574","11,2575,1","14,2576","14,2577","36,2578","14,2428","11,2579,148","14,2580","11,2581,69","14,2582,2583","11,2584,286","11,2585,286","15,2586","22,378,2587","14,2588","14,75","11,2589,316","17,2590","17,469","11,2591,2592","14,2593","14,2594","11,2595,148","13,2596","24,845","12,87,113","12,83,2597","24,2598","28,2599","11,2600,148","11,2601,286","49,2602,1160,1545","49,2603,1160,1545","7,2604","2,2604,14,15,2605","15,2606","2,2365,14,15,2607","50","11,2608,90","11,2609,90","11,2610,90","2,2611,14,15,2370","3,2611,14,15,2370","47,2612,14,2374","14,172,819","22,378,2613","28,2614","23,627,2615","23,614,592","37,2616","15,2617","22,832,2061","36,218","11,132,211","7,2618","13,2619","5,2620,2621","48,2622,2623","11,2624,2437","11,2625,148","12,641,2626","22,138,2627","11,2628,2629","22,378,2630","7,2631","17,2632","11,2633,148","22,867,2634","12,627,2635","12,932,978","23,97,726","1,2636,303","27,2637,303","11,2638,90","18,213,2639,103","22,378,2640","15,2641","11,2642,148","22,138,10","11,2241,148","14,2643","22,138,145","12,97,2644","18,213,2645","24,2646","37,636","24,2323","11,2647,90","11,2648,90","7,2649","2,2649,14,15,2650","22,1122","11,2651,148","14,1912","11,2652,90","11,1005,14","27,581,155,12","12,1480","1,2653","14,2654","14,2655","14,2656","14,2657","47,2658,2659,1863","7,2660,2661","17,2662","12,2663","2,2664","7,2664","28,1006","12,638,32","11,2665,286","27,2666","15,2667","2,2668,14,15,2669","47,2670,14,2671","7,2672","11,2673,141","12,647,2674","17,2675","12,592,892","12,837,1131","12,2676","14,2677","18,151,2678,103","18,806,2679,103","23,608,2680","11,2681,69","11,2682,275","4,2683,2684,2685","11,2686,1","11,2687,1","11,2688,499","11,2689,14","14,2690","23,611,2691","17,2692","22,138,2441","13,2693","11,2694,58","36,2695","12,97,59","21,32,2696","22,378,2697","3,2698,14,15,2699","3,2700,14,15,2701","3,2702,14,15,2703","3,2704,14,15,2705","3,2706,14,15,2707","2,2708,14,15,2709","2,2702,14,15,2710","7,2702","2,2700,14,15,2711","11,2712,2437","14,887","11,2530,90","24,2241","11,2713,148","12,627,2714","24,2715","11,2716,1","12,638,2717","15,854,129,130","12,32,113","14,2718","15,2719,129,1467","22,832,2720","12,1471","12,592,2721","1,2592,303,12","13,2722","24,2723","15,2724","11,2725,148","11,2726,90","47,2727,14,1863","14,2728","24,132","12,932,2729","27,2086","14,1523","1,2730,155,12","24,1242","27,14,155,12","1,778,303,12","12,592,2731","22,138,386","13,854,129","28,2732","12,59,1660","11,2733,90","22,378,2734","14,2735","1,2736,1430","14,2737","2,2738,14,15,2739","12,647,2740","22,378,10,489,2741","12,97,2742","42,2743,2744","42,2743,2745","42,2743,2746","13,2747","15,2747","1,878,303","14,868,1","17,2748","14,1078","12,47,60","11,2749,69","12,592,2655","11,2750,69","13,2751","22,867,1076","13,2752","15,2752","13,2753","7,2754","7,2755","14,2756","27,2757","15,2758,129,1467","11,1497,148","15,2759","11,2760,148","11,1503,69","11,2761,69","11,2762,1","11,2763,69","11,2764,148","15,2765","7,303,2766","15,2767","47,2768,14,2769","11,663,148","11,2770,93","12,592,213","25,2771,2772","11,2773,148","22,378,922","12,592,2774","2,2649,14,15,2775","11,2776,58","11,2777,1","7,2778,555","11,2779,2780","23,641,2781","14,2782","14,2783","17,2784","11,2785,69","11,2786,499","11,2787,90","12,592,1122","51","22,14,1884","23,932,1258","12,165,113","12,973,606","12,47,2788","37,2789","14,2790","17,2791","13,560,129","27,2792,155","1,778,303","14,1283,709","7,2793","11,2794,148","27,2086,303,322","27,778,303","12,592,2795","12,647,990","12,1236,2796","23,32,2797","11,1932,148","14,2798","22,378,2799","17,2062","14,1311","11,2800,93","16,83,1,211,85,2801","22,138,2802","21,2803,2804,179,2805","27,2806,2583,12","14,1917","12,641,1893","11,2807,69","37,634","7,2808","14,2809","23,498,891","11,2810,69","13,2811","11,2812,148","16,83,1,211,85,1247","12,83,2465,2813","12,932,2814","14,2815","11,2816,141","24,2817","11,2818,1","10,2819","14,2820","17,2821","11,2822,499","7,2823","11,2824,69","15,283,14,130","15,2566","1,2086,155,12","12,641,2825","7,2826","7,2827","7,2828","12,1236,2829","15,2830","14,2831","14,2832","14,2833,819","14,2834","22,832,2835","22,829,2836","7,2837","7,2838","7,2839","5,2840,14,2841","5,2842,14,2843","5,2844,14,2845","5,2846,14,2845","5,2847,14,2848","5,2849,14,2850","2,2851,14,15,2852","12,97,60","1,1123","2,2853,14,15,2854","2,2855,14,15,2856","11,2857,148","11,2858,1","20,2859,122,2860,85,2861","11,2862,2863","12,1236,2864","11,2865,148","16,87,1,84,85,2866","22,138,2867","11,2868,2869","14,2870","14,2871","15,2872","2,2873,14,15,2874","14,2520","4,2875,14,2623","14,2876","23,83,2877","11,2878,14","43,2879","13,2880","27,2881,14,12","11,2882,58","11,1333,58","2,2883,14,15,2884","15,2885","10,2886","12,2072,2887","12,638,2061","12,1638,2888","14,2061","14,57","11,2889,90","11,2890,1","14,2891","12,451,113","22,378,2892,489,2893","48,2894,2623","11,2895,58","15,2896","24,1497","2,2897,14,15,2898","40,2899,15,2900","4,2901,14,2623","11,1114","2,2902,14,15,2903","22,378,2904","12,83,2905","10,2906","14,97","18,213,2907,674","18,213,2908,674","18,213,2909,674","22,378,1064","22,832,2910","12,932,2911","17,2235","7,2912","30,2913,2914","17,2915","12,83,2916","15,2917","11,2918,58","22,138,2919","11,2920,90","52,2921","11,2922,58","14,2923","11,2924,2925","41,2926","10,2927","11,2928","7,2929","37,2930","7,2931","12,1113,2932","15,2933","11,2934,1464","28,712","10,2935","1,14,559,12","10,2936","12,611,2937","11,2938,90","30,2939,2940","18,213,2941","22,832,1293","14,2942","11,580,90","28,578","22,378,2943","17,2944","12,894,2945","10,1516,316,1091","7,2946","7,2947","11,2948,69","22,378,2949","15,2950","23,97,2951","10,2952","12,1609,2953","28,1162","23,97,2954","11,2955,286","23,83,650","11,2956,499","11,2957,499","15,2958","11,2959,286","17,2960","11,2961,148","12,611,83","22,832,658","10,2962","22,378,2963","10,2964","16,145,1,84,85,2965","16,145,1,2966,85,902","22,832,1580","7,2967","22,832,1029","12,932,892","22,378,2968","12,932,922","2,2969,14,15,2970","2,2971,14,15,2972","15,2973","14,2974","20,62,2975,2976","20,62,2977,69","11,2978,148","12,608,1076","11,1026,148","19,149,2979","22,378,2980","14,2981","47,2982,14,2983","5,2984,14,2985","11,2986,58","11,2987,14","14,2242","12,2988","14,2989","24,2990","13,2991","17,2992","26,2993,1646","26,2994,2995","26,2996,2997","26,2998,2999","14,3000","13,3001","24,3002","15,1684","14,3003","22,378,616","23,1609,3004","17,1856","17,2937","15,1427,129","7,3005","7,3006","12,83,616","15,3007","12,932,637","11,3008,90","18,213,3009","48,3010,2623","13,2622","7,3011","2,3012,14,15,3013","17,3014","26,3015,3016","26,3017,3018","26,3019,3020","2,3021,14,15,3022","2,303,3023,15,3024","2,3025,14,15,3026","14,1160,709","11,3027,148","27,3028","1,3029,3030","14,3031","12,592,3032","11,3033,69","16,145,1,3034,85,3035","18,3036,3037,103","1,14,14,1","11,3038,286","11,3039,148","11,3040,148","11,3041,148","11,3042,148","11,3043,141","2,3044,3045,15,3046","2,3044,3047,15,3046","2,3048,14,15,3046","7,3048","7,3044,3045","7,3044,3047","47,3049,3050,1863","22,3051,386","7,3052","12,73,643","22,378,3053","11,3054,90","11,3055,211","11,3056,90","11,3057,286","17,3058","24,3059","1,3060,303","14,3061,986","11,3062,90","22,3063,606","11,3064,148","24,3065","24,3066","7,3067","47,3068,3069,1863","47,3070,3071,1863","47,3072,14,1863","11,3073,499","11,1242,499","12,97,3074","25,2365,3075","24,3076","14,113,709","11,3077,58","12,97,3078","7,3079","3,3080,14,15,18","44,3081,15,3082","11,3083,286","12,83,564","13,3084","7,3085","11,1989,1","11,3086,148","11,3087,69","21,3088,3089","12,1264,3090","12,97,985","30,3091,3092","5,3093,3094,3095","5,3096,3097,3095","18,213,2531,103","18,213,3098,103","12,592,3099","30,2172,3100","13,3101,129","11,1020,148","22,2060,589","15,3102","12,32,564","11,3103,14","11,3104,14","12,97,3105","10,747,499","11,847,148","15,3106","11,3107,93","12,932,1076","22,832,3108","12,97,1214","11,3109,286","11,3110,148","11,3111,148","11,660,58","12,1236,919","12,592,3112","14,3113","12,87,2428","14,14,3114","14,3115","28,3115","36,3116","22,829,3117","11,3118,286","14,1293","37,2167","28,2224","37,2224","11,3119,148","12,1162","14,62,3120","11,3121,148","23,1236,3122","22,832,726","15,854,129,1467","1,2268,14,322","12,97,3123","21,1733,3124,137","23,97,3125","37,1853","11,3126,148","49,3127,2215,1153","23,97,608","23,701,3128","7,3129","14,3130","23,3131,3132","10,747,3133","12,647,3134","10,3135","15,283,3136","11,3137,69","11,3138,69","12,592,3139","11,3140,148","12,611,616","11,3141,148","22,832,1611","14,3142","14,2061,986","12,1588,589","14,3143","7,303,3144","7,303,3145","22,829,1122","15,3146","12,97,3147","14,636","23,62,3148","15,3149","11,278,275","22,832,83","21,3088,3089,179,3150","25,283,3151","14,3152","14,14,559","27,3153,155,1591","11,3154,69","14,3155","22,378,3156","10,3157","11,3158,1","2,303,3159,15,3160","16,3161,1,3162,85,3163","22,832,3164","22,378,3165","11,3166,90","10,3167","17,3168","17,3169","17,3170","17,3171","17,172","17,3172","11,2760,58","17,1096","17,3173","12,932,3174","18,213,3175,674","14,3176","10,3177,499","15,3178","16,616,499,3179","11,3180,69","12,973,3181","22,832,975","23,894,3182","11,3183,14","12,1588,3184","22,832,3185","22,832,3186","14,3186","11,958,90","22,832,1129","11,3187,58","11,3188,93","14,3189","30,1773,3190","19,149,3191","16,3192,1,3193,85,3194","22,138,3195","22,829,560","2,3196,14,15,3197","13,3198","11,3199,90","11,3200,90","11,3201,286","11,3202,286","37,283","17,3203","15,3204","14,283","22,138,658","41,3205,3206","13,3207","22,138,3208","40,3209,15,3197","40,3210,14,15,1865","40,3211,15,1865","1,3212,303","14,1520","27,3213,155,12","22,378,3214","12,932,113","7,3215","14,3216","22,3217,877","28,3218","14,3219","24,3220","14,3221","11,3222","10,3223","10,3224","22,832,3225","37,1122","14,3226","15,3227","13,3227","2,2365,14,15,3228","3,2365,14,15,3228","7,2691,3229","22,832,299","7,3230","15,3231","11,3232,69","11,3233,148","11,3234,69","11,3235,90","3,3236,14,15,3237","44,3238,15,3239","22,378,810","12,936","11,3240,90","11,3241","11,3242","40,3243,15,3244","14,3245","22,832,3246","11,3247,148","22,378,806","12,1588,990","14,3248","12,932,3249","22,1883,606","22,1049,172","14,3250","44,3251,15,3252","11,3253,90","10,3254","14,3255","40,3256,15,3257","12,611,1283","22,378,3258","14,301","14,3259","12,638,3260","12,932,3260","14,2533,155","10,3261","37,1042","22,138,3262","14,3263","11,3264,1","44,3265,15,3266","12,145,3267","10,3268","10,3269","37,3270","15,3271","15,3272","10,3273","12,299,616","11,3274,93","15,3275","14,3276","14,3277","16,3278,1893,14,85,3279","8,3280","8,3281","31,3281,15,3282","30,3283,3284","14,3285","11,3286,69","11,3287,90","11,3288,90","11,1226,90","11,3289,90","11,3290,69","28,3291","17,3292","44,3293,15,3294","11,3295,14","22,1168,3296","11,3297,58","11,1687,58","17,2310","22,14,3298","17,3064","11,3299,90","11,3300,90","11,386,211","10,3301","11,1161,90","12,592,3302","11,3303,90","16,3304,1,14,85,3305","43,3306","42,3307,3308","14,3309","10,386","11,3310,499","22,378,3311","11,3312,286","7,3313","2,3314,14,15,38","23,894,3315","40,3316,15,3317","2,386,14,15,1865","40,3318,15,3319","19,204,3320","1,3321,303,12","7,3322","10,3323","11,3324,148","46,3325,15,3326","13,3327,129","22,829,3328","14,3329","11,1162,275","22,378,3330","14,14,3331","23,1611,3332","23,3333,3332","11,3334,148","11,3335,148","15,3336","13,3336","22,378,3337","43,3338","14,3339","22,378,949","28,616","28,3340","14,3340","31,3341,15,3342","18,990,3343,103","28,3344","12,1588,616","11,3345,58","11,3346,58","22,14,3347","28,3348","23,97,3349","14,3350","11,3351,90","11,3352,90","11,3353","43,3354","43,3355","7,3356","20,3357,3358","20,3357,3359","20,3357,3360","20,3357,3361,3362","37,637","27,2159,303","12,3363,3364","13,3365","13,3366","14,3367","10,3368","22,378,3369","2,3370,14,15,3371","22,832,3372","11,3373,58","11,3374,69","16,87,1,3375,85,386","16,3376,1,1548,85,3377","3,3378,14,15,38","44,3379,15,38","30,3380,3381","11,3382,58","11,3383,148","28,1283","22,378,3384","17,3385","10,3386","12,687,755","14,3340,709","28,3340,385","22,138,3387","15,2145","43,3388","1,3389,333,12","13,3390","24,3391","11,3392,148","1,3393,303,322","11,3394,90","11,3395,1","27,3396,155,12","12,611,3397","1,3398,303","3,3399,14,15,2363","16,107,1,3375,85,2487","43,3400","43,3401","40,3402,15,3403","2,3404,14,15,3403","16,83,1,1548,85,3405","12,932,3406","13,283,3407","12,611,3408","14,3409","40,3410,15,3411","40,3412,15,3411","40,3413,15,3414","22,832,3415","14,3416","22,3417","2,3418,14,15,3419","22,829,3420","23,3421,3422","23,3423,3422","15,3424","15,560,3425","14,3426","14,3427","28,3428","22,1435,3429","14,2341,155","11,3430,148","15,3431","22,378,62,3432,499","18,990,699,153,154,155","11,3433,69","3,3434,14,15,3435","44,3436,15,3435","2,3437,14,15,38","11,3438,69","14,3439","14,1218","14,3440","11,3441,69","11,3442,14","16,3304,1,108,85,3443","36,3444","7,3445","15,3446","22,138,1350","8,3447","2,3448,14,15,3449","17,3450","31,3451,15,3452","14,3453","22,832,3454","14,3455","22,3456,3457","11,132,148","8,3458","5,3459,3460,3461","15,3462","49,3463,1160,1545,3464,3465","40,3466,15,3467","53,3468,3469","14,3470","22,14,3471","14,3472","15,3473","46,3474,15,3475","26,3476,3477","22,14,3478","15,3479","22,829,3480","14,3481","11,3482,90","14,14,331","11,3483,58","11,3484,58","43,3485","43,3486","3,3487,14,15,3197","15,3488","26,1684,3489","25,1684,3489","14,3490","15,872,65","7,3491","22,138,3492","11,3493,148","11,560,286","11,2076,286","14,3494","15,3495","14,3496","16,3497,1,148,85,3498","2,3499","7,3500","49,3501,2215,1153","15,560,14,14,105,3502","2,3503,14,15,3504","16,1113,1,3505,85,3506","23,3507,3508","10,3509","14,3510","16,47,1,3511,85,3512","26,1498,3513","26,3514,3515","14,3516","11,3517,90","22,378,3518","7,3519","7,3520","13,3521","11,3522,148","12,97,159","17,3523","24,3524","23,687,1155","15,3525","11,3526,58","11,2076,58","37,3527","11,3528,90","13,3529","17,2355","13,3530","11,3531,148","7,3532","22,14,3533","11,3534,148","16,3535,1,3536,85,3537","22,14,648","13,3538","11,3539,14","7,3540","11,3541,275","36,3542","11,3543,286","11,3544,286","13,3545","11,3546,286","16,1825,1386,3547,85,3548","13,3549","15,3550","5,3551,14,3552","11,3553,148","11,3554,148","23,3555,611","15,3556","18,3557,3558,103","13,3559","13,3560","13,3561","18,213,3562,674","11,3563,148","15,3564","54,3565,15,3566","24,3567","11,2691,69","15,3568","11,3569,286","15,3570","13,3571","13,3572","13,3573","15,3573","13,3574","15,3574","55,3575","13,3576","15,3576","15,3577","13,3578","15,3579","54,3580,15,38","11,3581,275","11,3582,148","11,3583,148","11,3584,148","11,3585,148","11,3586,148","11,3587,148","17,61","17,3588","24,3589","28,3590","23,3591,3592","13,3593","15,3594","15,3595","15,3596","15,3597","13,3598","13,3599","13,3600","11,3601,148","15,3602","15,3603","13,3604","15,3605","15,3606","15,3607","13,3608","15,3609","13,3610","28,32","28,3116","13,3611","14,3612","15,3613","13,3614","15,3614","13,3615","28,3616","12,32,606,1619","12,97,3617","12,3618,3619","12,62,3620","23,3263,3621","40,3622,15,3623"];
    const args = /* 3624 */ ["JSON.stringify","0","[?.attestationRequest][?.context.client.userAgent*=\"channel\"].context.client[?.clientName==\"WEB\"]+={\"clientScreen\":\"CHANNEL\"}","[?.attestationRequest][?.context.client.userAgent*=\"oaeb\"]+={\"params\":\"oAEBogYBLg\"}","[?.attestationRequest][?.context.client.userAgent*=\"eafg\"]+={\"params\":\"eAFgAQ\"}","[?.attestationRequest][?.context.client.userAgent=/channel|oaeb|eafg|yaf4/].playbackContext.contentPlaybackContext.referer=repl({\"regex\":\"(?:#reloadxhr)?$\",\"replacement\":\"#reloadxhr\"})","[?.createCommentParams].context.client.userAgent=repl({\"regex\":\"/; (channel|oaeb|eafg|yaf4)\\b/\",\"replacement\":\"\"})","[?.serializedThirdPartyEmbedConfig][?.context.client.userAgent*=\"channel\"].context.client[?.clientName==\"WEB_EMBEDDED_PLAYER\"]+={\"clientScreen\":\"CHANNEL\"}","[?.serializedThirdPartyEmbedConfig][?.context.client.userAgent*=\"eafg\"]+={\"params\":\"eAFgAQ\"}","[?.context.thirdParty.embeddedPlayerContext][?.context.client.userAgent=/channel|eafg|yaf4/].playbackContext.contentPlaybackContext.referer=repl({\"regex\":\"(?:#reloadxhr)?$\",\"replacement\":\"#reloadxhr\"})","[native code]","17000","0.001","adPlacements adSlots playerResponse.adPlacements playerResponse.adSlots [].playerResponse.adPlacements [].playerResponse.adSlots","","propsToMatch","/\\/player(\\?|$)/","adPlacements adSlots playerResponse.adPlacements playerResponse.adSlots","/playlist?","endpoint.watchEndpoint.unserializedPrefetchData.playerResponse.playerAds endpoint.watchEndpoint.unserializedPrefetchData.playerResponse.adPlacements endpoint.watchEndpoint.unserializedPrefetchData.playerResponse.adSlots","/resolve_url?","/\\/player(?:\\?.+)?$/","\"adPlacements\"","\"no_ads\"","/playlist\\?list=|\\/player(?:\\?.+)?$|watch\\?[tv]=/","/\"adPlacements.*?([A-Z]\"\\}|\"\\}{2,4})\\}\\],/","/\"adPlacements.*?(\"adSlots\"|\"adBreakHeartbeatParams\")/gms","$1","player?","\"adSlots\"","/^\\W+$/","Node.prototype.appendChild","fetch","Request","entries.[-].command.reelWatchEndpoint.adClientParams.isAd","/get_watch?","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.viewer.sideFeedUnit.nodes.[].new_adverts.nodes.[-].sponsored_data","data.viewer.sideFeedUnit.nodes.[].new_adverts.nodes.[-].sponsored_data","/graphql","..data.viewer..nodes.*[?.__typename==\"AdsSideFeedUnit\"]","matches","/^.{1000,}/","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.serpResponse.results.edges.[-].rendering_strategy.view_model.story.sponsored_data.ad_id","..nodes.*[?.sponsored_data]",".data[?.category==\"SPONSORED\"].node","..node[?.*.__typename==\"SponsoredData\"]",".data.viewer.news_feed.edges.*[?.category==\"SPONSORED\"].node","JSON.parse","Function.prototype.toString","Node.prototype.insertBefore","Element.prototype.insertAdjacentElement","Element.prototype.append","Element.prototype.prepend","Element.prototype.before","Element.prototype.after","Object.getOwnPropertyDescriptor","XMLHttpRequest.prototype","console.clear","undefined","globalThis","break;case","WebAssembly","atob","/vast.php?","/click\\.com|preroll|native_render\\.js|acscdn/","length:10001","]();}","500","162.252.214.4","true","c.adsco.re","adsco.re:2087","/^ [-\\d]/","Math.random","parseInt(localStorage['\\x","adBlockDetected","Math","localStorage['\\x","-load.com/script/","length:101",")](this,...","3000-6000","(new Error(","document.getElementById","json:\"body\"","condition","ad-detection-bait","document.querySelector","-id-","scriptBlocked","false","blocked","testUrls","[]","Handlers","Settings","initializeAdblockDetection","document.createElement","detection-bait",".offsetHeight>0","/^https:\\/\\/pagead2\\.googlesyndication\\.com\\/pagead\\/js\\/adsbygoogle\\.js\\?client=ca-pub-3497863494706299$/","data-instype","ins.adsbygoogle:has(> div#aswift_0_host)","stay","url:https://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-3497863494706299 method:HEAD mode:no-cors","throttle","121","String.prototype.indexOf","json:\"/\"","/premium","HTMLIFrameElement.prototype.remove","iframe[src^=\"https://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-3497863494706299\"]","Worker.prototype.postMessage","adblock","4000-","g.doubleclick.net","length:100000","String.prototype.includes","/Copyright|doubleclick$/","favicon","length:252","Headers.prototype.get","/.+/","image/png.","/^text\\/plain;charset=UTF-8$/","json:\"content-type\"","cache-control","Headers.prototype.has","summerday","length:10","{\"type\":\"cors\"}","/offsetHeight|loaded/","HTMLScriptElement.prototype.onerror","pagead2.googlesyndication.com/pagead/js/adsbygoogle.js method:HEAD","emptyStr","Node.prototype.contains","{\"className\":\"adsbygoogle\"}","abort","load","showFallbackModal","Object.prototype.hasRightPartnership","falseFunc","Object.prototype.hasLeftPartnership","Object.prototype.hasTopPartnership","Object.prototype.hasBottomPartnership","document.querySelectorAll","security.js","Element.prototype.attachShadow","noopFunc","HTMLAnchorElement.prototype.click","a[target=\"_blank\"]","style","div[class][style*=\"2147483647\"]","asap","quitAfter","1000","document.adoptedStyleSheets","OffscreenCanvas.prototype.getContext","Image",".js","Element.prototype.removeChild","/blocked|tick/","/click|load/","/document\\.location|pop\\.|exo|cookie|\\.php/","/ok_|pemsrv\\.com|window\\.location\\.href/","parseInt","json:\"1800000000000\"","/^(179\\d{10}|null)$/","parseFloat","Number","/^179\\d{10}$/","/^https:\\/\\/s\\.pemsrv\\.com.+/","window.location.href","doAdRedirect","/^wall-backdrop$/","/unknown|BLOCKED/i","blurred","Document.prototype.createElement","/^area$/","prevent","HTMLAreaElement.prototype.href","HTMLIFrameElement.prototype.contentDocument","/^(?:pointerdown|pointerup|touchstart|touchend|mousedown|mouseup|click)$/","native code","MouseEvent","/^click$/","Document.prototype.getElementsByName","/^(?=[0-9a-z]*[0-9])[0-9a-z]{8}$/","CSSStyleDeclaration.prototype.getPropertyValue","/^--[0-9a-f]{6,8}$/","/^[\\s\\S]{20000,}$/","Object.getPrototypeOf","/^\\[object Node\\]$/","Document.prototype.importNode","/^$/","Range.prototype.createContextualFragment","/<[Aa][Rr][Ee][Aa]\\b/","Document.prototype.createElementNS","/^/|/^area$/","PointerEvent","Document.prototype.createEvent","/^[Mm][Oo][Uu][Ss][Ee][Ee][Vv][Ee][Nn][Tt][Ss]?$/","EventTarget.prototype.dispatchEvent","area, a[target]:not([target=\"_self\"]):not([target=\"_top\"]):not([target=\"_parent\"])","HTMLElement.prototype.click","HTMLFormElement.prototype.submit","form[target]:not([target=\"_self\"]):not([target=\"_top\"]):not([target=\"_parent\"])","HTMLFormElement.prototype.requestSubmit","/^(?:click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend)$/","/^function\\s*\\(\\w+\\)\\s*\\{\\s*return\\s+\\w+\\(\\w+\\);?\\s*\\}$/","document.onclick","null","document.onmousedown","onclick","onmousedown","HTMLFormElement.prototype.submit HTMLFormElement.prototype.requestSubmit","navigator.userActivation.isActive","/__|aHR/","/^/","!/challenges\\.cloudflare\\.com|hcaptcha|recaptcha/","/HTMLIFrameElement/","/^(?![\\s\\S]*challenges\\.cloudflare\\.com)[\\s\\S]*\\/script\\.min\\.js/","Node.prototype.replaceChild","Element.prototype.replaceWith","/^/|/HTMLIFrameElement/","Navigator.prototype.sendBeacon","/\\/i\\/[0-9a-f]{8}\\/[0-9a-f]{10}|\\/api\\/v1\\/|[?&]ver=[0-9a-z]{6}\\.[0-9a-f]{8}/","URL.createObjectURL","Element.prototype.setHTMLUnsafe","Document.parseHTMLUnsafe","Node.prototype.appendChild Element.prototype.prepend Element.prototype.append Node.prototype.insertBefore Element.prototype.after Element.prototype.before Function.prototype.toString fetch Object.getOwnPropertyDescriptor Object.prototype.hasOwnProperty Array.isArray Element.prototype.attachShadow","Element.prototype.setAttribute","/^[Ss][Rr][Cc][Dd][Oo][Cc]$/","/^ov$/","/^/|/^ov$/","HTMLDialogElement.prototype.showModal","HTMLElement.prototype.showPopover","HTMLElement.prototype.togglePopover","Object.prototype.stage","/./","Document.prototype.adoptNode","Document.prototype.write","/[Ss][Hh][Aa][Dd][Oo][Ww][Rr][Oo][Oo][Tt]/","Document.prototype.writeln","Document.prototype.write Document.prototype.writeln Document.prototype.adoptNode","Document.prototype.write Document.prototype.writeln Document.prototype.adoptNode Element.prototype.attachShadow","Element.prototype.replaceChildren","Object.create","/^stackDepth:\\d+(?:\\t [^\\t]*(?:injectedScript|inlineScript)[^\\t]*)*\\t (?:[^\\t .]*[<\\/] )?https?:\\/\\/[^\\t ]+\\/script\\.min\\.js[^\\t]*(?:\\t [^\\t]*\\/script\\.min\\.js[^\\t]*)*$/","Object.setPrototypeOf","|null","Reflect.setPrototypeOf","|/[Ss][Hh][Aa][Dd][Oo][Ww][Rr][Oo][Oo][Tt]/","/<[Tt][Ee][Mm][Pp][Ll][Aa][Tt][Ee]\\s*$/","/^\\w+-/","|/^\\w+-/","CSSStyleSheet.prototype.replaceSync","CSSStyleSheet.prototype.replace","CSSStyleSheet.prototype.insertRule","CSSStyleSheet.prototype.addRule","CSSGroupingRule.prototype.insertRule","CustomElementRegistry.prototype.define","/\\/script\\.min\\.js/","document.prerendering","Keen","stream.insertion","/video/auth/media","akamaiDisableServerIpLookup","MONETIZER101.init","/outboundLink/","Object.prototype.adService.initialize","v.fwmrm.net/ad/g/","<vmap:VMAP xmlns:vmap=\"http://www.iab.net/videosuite/vmap\" version=\"1.0\"></vmap:VMAP>","DD_RUM.addAction","nads.createAd","trueFunc","t++","dvtag.getTargeting","ga","class|style","div[id^=\"los40_gpt\"]","huecosPBS.nstdX","config.globalInteractions.[].bsData","googlesyndication","DTM.trackAsyncPV","_satellite","{}","_satellite.getVisitorId","mobileanalytics","pp_adblock_is_off","newPageViewSpeedtest","pubg.unload","generateGalleryAd","mediator","Object.prototype.subscribe","gbTracker","gbTracker.sendAutoSearchEvent","Object.prototype.vjsPlayer.ads","marmalade","setInterval","url:ipapi.co","doubleclick","isPeriodic","*","data-woman-ex","a[href][data-woman-ex]","data-trm-action|data-trm-category|data-trm-label",".trm_event","KeenTracking","network_user_id","cloudflare.com/cdn-cgi/trace","WP.prebid","onLoad","History","/(^(?!.*(Function|HTMLDocument).*))/",".call(null)","10","api","google.ima.OmidVerificationVendor","Object.prototype.omidAccessModeRules","googletag.cmd","skipAdSeconds","0.02","/recommendations.","_aps","/api/analytics","Object.prototype.setDisableFlashAds","DD_RUM.addTiming","chameleonVideo.adDisabledRequested","AdmostClient","analytics","15000","(null)","5000","datalayer","Object.prototype.isInitialLoadDisabled","lr-ingest.io","listingGoogleEETracking","dcsMultiTrack","urlStrArray","pa","Object.prototype.setConfigurations","/gtm.js","JadIds","Object.prototype.bk_addPageCtx","Object.prototype.bk_doJSTag","passFingerPrint","optimizely","optimizely.initialized","break;case $.","google_optimize","google_optimize.get","_gsq","_gsq.push","_gsDevice","Object.prototype.renderDirect):matches-path(/\\/(?:weather\\/|pogoda\\/|hava\\/)/","iom","iom.c","_conv_q","_conv_q.push","google.ima.settings.setDisableFlashAds","pa.privacy","populateClientData4RBA","YT.ImaManager","UOLPD","UOLPD.dataLayer","__configuredDFPTags","URL_VAST_YOUTUBE","Adman","dplus","dplus.track","_satellite.track","/EzoIvent|TDELAY/","google.ima.dai","/froloa.js","adv","gfkS2sExtension","gfkS2sExtension.HTML5VODExtension","click","/event_callback=function\\(\\){window\\.location=t\\.getAttribute\\(\"href\"\\)/","AnalyticsEventTrackingJS","AnalyticsEventTrackingJS.addToBasket","AnalyticsEventTrackingJS.trackErrorMessage","initializeslideshow","b()","3000","ads","fathom","fathom.trackGoal","Origami","Origami.fastclick","{\"value\": \".ad-placement-interstitial\"}",".easyAdsBox","jad","hasAdblocker","Sentry","Sentry.init","TRC","TRC._taboolaClone","fp","fp.t","fp.s","initializeNewRelic","turnerAnalyticsObj","turnerAnalyticsObj.setVideoObject4AnalyticsProperty","turnerAnalyticsObj.getVideoObject4AnalyticsProperty","optimizelyDatafile","optimizelyDatafile.featureFlags","fingerprint","fingerprint.getCookie","gform.utils","gform.utils.trigger","get_fingerprint","moatPrebidApi","moatPrebidApi.getMoatTargetingForPage","readyPromise","cpd_configdata","cpd_configdata.url","yieldlove_cmd","yieldlove_cmd.push","dataLayer.push","1.1.1.1/cdn-cgi/trace","_etmc","_etmc.push","freshpaint","freshpaint.track","ShowRewards","stLight","stLight.options","DD_RUM.addError","sensorsDataAnalytic201505","sensorsDataAnalytic201505.init","sensorsDataAnalytic201505.quick","sensorsDataAnalytic201505.track","s","s.tl","taboola timeout","clearInterval(run)","smartech","/TDELAY|EzoIvent/","sensors","sensors.init","/piwik-","2200","2300","sensors.track","googleFC","adn","adn.clearDivs","_vwo_code","live.streamtheworld.com/partnerIds","gtag","_taboola","_taboola.push","clicky","clicky.goal","WURFL","_sp_.config.events.onSPPMObjectReady","gtm","gtm.trackEvent","mParticle.Identity.getCurrentUser","_omapp.scripts.geolocation","{\"value\": {\"status\":\"loaded\",\"object\":null,\"data\":{\"country\":{\"shortName\":\"\",\"longName\":\"\"},\"administrative_area_level_1\":{\"shortName\":\"\",\"longName\":\"\"},\"administrative_area_level_2\":{\"shortName\":\"\",\"longName\":\"\"},\"locality\":{\"shortName\":\"\",\"longName\":\"\"},\"original\":{\"ip\":\"\",\"ip_decimal\":null,\"country\":\"\",\"country_eu\":false,\"country_iso\":\"\",\"city\":\"\",\"latitude\":null,\"longitude\":null,\"user_agent\":{\"product\":\"\",\"version\":\"\",\"comment\":\"\",\"raw_value\":\"\"},\"zip_code\":\"\",\"time_zone\":\"\"}},\"error\":\"\"}}","JSGlobals.prebidEnabled","i||(e(),i=!0)","2500","elasticApm","elasticApm.init","ga.sendGaEvent","adConfig","ads.viralize.tv","adobe","MT","MT.track","ClickOmniPartner","adex","adex.getAdexUser","Adkit","Object.prototype.shouldExpectGoogleCMP","apntag.refresh","pa.sendEvent","Munchkin","Munchkin.init","ttd_dom_ready","ramp","appInfo.snowplow.trackSelfDescribingEvent","_vwo_code.init","adobePageView","adobeSearchBox","elements",".dropdown-menu a[href]","dapTracker","dapTracker.track","newrelic","newrelic.setCustomAttribute","adobeDataLayer","adobeDataLayer.push","Object.prototype._adsDisabled","Object.defineProperty","1","json:\"_adsEnabled\"","_adsDisabled","utag","utag.link","_satellite.kpCustomEvent","Object.prototype.disablecommercials","Object.prototype._autoPlayOnlyWithPrerollAd","Sentry.addBreadcrumb","freestar.newAdSlots","String.prototype.allReplace","executaGoogleAnalytics3","initJWPlayerMux","initJWPlayerMux.utils","initJWPlayerMux.utils.now","ambossAnalytics","ambossAnalytics.getUserAttribution","dataset.ready","script[src^=\"https://www.googletagmanager.com/gtag/js?id=\"]","Osano","Osano.cm","Osano.cm.addEventListener","Osano.cm.removeEventListener","pa.getVisitorId","googletag.setConfig","RISKX","RISKX.go","RISKX.setSid","Sentry.configureScope","baMet.register","Object.prototype.componentInScreen","HSBC","json:{\"SITE\":{},\"DCS\":{},\"PAGE\":{}}","smetrics.bankofamerica.com","_uxa","_uxa.push","Sentry.onLoad","String.prototype.trim","/^STOP_GTM_WARNING$/","IMA_ADS","getUserConsentStatus","json:{\"dailymotion\":true}","as","function","googleAnalytics","ytInitialPlayerResponse.playerAds","ytInitialPlayerResponse.adPlacements","ytInitialPlayerResponse.adSlots","playerResponse.adPlacements","playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots important","reelWatchSequenceResponse.entries.[-].command.reelWatchEndpoint.adClientParams.isAd entries.[-].command.reelWatchEndpoint.adClientParams.isAd","url:/reel_watch_sequence?","..itemSectionRenderer.contents.*[?.adSlotRenderer]","/get_watch","Object","fireEvent","enabled","force_disabled","hard_block","header_menu_abvs","10000","adsbygoogle","nsShowMaxCount","toiads","objVc.interstitial_web","adb","navigator.userAgent","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.serpResponse.results.edges.[-].relay_rendering_strategy.view_model.story.sponsored_data.ad_id","/\\{\"node\":\\{\"role\":\"SEARCH_ADS\"[^\\n]+?cursor\":[^}]+\\}/g","/api/graphql","/\\{\"node\":\\{\"__typename\":\"MarketplaceFeedAdStory\"[^\\n]+?\"cursor\":(?:null|\"\\{[^\\n]+?\\}\"|[^\\n]+?MarketplaceSearchFeedStoriesEdge\")\\}/g","/\\{\"node\":\\{\"__typename\":\"VideoHomeFeedUnitSectionComponent\"[^\\n]+?\"sponsored_data\":\\{\"ad_id\"[^\\n]+?\"cursor\":null\\}/","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.node","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.node.story.sponsored_data.ad_id","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.marketplace_search.feed_units.edges.[-].node.story.sponsored_data.ad_id","require.0.3.0.__bbox.require.[].3.1.__bbox.result.data.viewer.marketplace_feed_stories.edges.[-].node.story.sponsored_data.ad_id","data.viewer.instream_video_ads data.scrubber","..node[?.__typename==\"MarketplaceFeedAdStory\"]","__eiPb","detector","showAds","adBlockerDetected","show","SmartAdServerASMI","repl:/\"adBlockWallEnabled\":true/\"adBlockWallEnabled\":false/","adBlockWallEnabled","_sp_._networkListenerData","SZAdBlockDetection","_sp_.config","AntiAd.check","open","showNotice","_sp_","$","_sp_.mms.startMsg","retrievalService","admrlWpJsonP","yafaIt","LieDetector","PopSettings","newcontent","ExoLoader.serve","Fingerprint2","request=adb","AdController","popupBlocked","/\\}\\s*\\(.*?\\b(self|this|window)\\b.*?\\)/","_0x","stop","onload","ga.length","adblock_added","setTimeout","admc","exoNoExternalUI38djdkjDDJsio96","String.prototype.charCodeAt","ai_","window.open","adcashMacros","SBMGlobal.run.pcCallback","SBMGlobal.run.gramCallback","(!o)","(!i)","Object.prototype.hideAds","Object.prototype._getSalesHouseConfigurations","player-feedback","samInitDetection","decodeURI","decodeURIComponent","Date.prototype.toUTCString","Adcash","lobster","openLity","ad_abblock_ad","String.fromCharCode","shift","PopAds","AdBlocker","Adblock","addEventListener","displayMessage","runAdblock","jQuery","TestAdBlock","ExoLoader","loadTool","cticodes","imgadbpops","document.write","redirect","4000","inlineScript","RunAds","/^(?:click|mousedown)$/","bypassEventsInProxies","jQuery.adblock","test-block","adi","ads_block","blockAdBlock","exoOpts","doOpen","prPuShown","flashvars.adv_pre_src","showPopunder","IS_ADBLOCK","page_params.holiday_promo","__NA","ads_priv","ab_detected","adsEnabled","document.dispatchEvent","t4PP","href|target","a[href=\"https://imgprime.com/view.php\"][target=\"_blank\"]","complete","String.prototype.charAt","sc_adv_out","mz","ad_blocker","AaDetector","_abb","puShown","/doOpen|popundr/","pURL","readyState","serve","stop()","btoa","AdBlockDetectorWorkaround","apstagLOADED","jQuery.hello","/Adb|moneyDetect/","isShowingAd","VikiPlayer.prototype.pingAbFactor","player.options.disableAds","__htapop","exopop","/^(?:load|click)$/","popMagic","script","atOptions","XMLHttpRequest","flashvars.adv_pre_vast","flashvars.adv_pre_vast_alt","x_width","getexoloader","disableDeveloper","oms.ads_detect","Blocco","2000","_site_ads_ns","hasAdBlock","pop","ltvModal","luxuretv.config","popns","pushiserve","creativeLoaded-","exoframe","/^load[A-Za-z]{12,}/","rollexzone","tick","registerLazyExo","ALoader","Object.prototype.AdOverlay","tkn_popunder","detect","dlw","40000","ctt()","can_run_ads","test","adsBlockerDetector","NREUM","pop3","__ads","ready","popzone","FlixPop.isPopGloballyEnabled","/exo","ads.pop_url","checkAdblockUser","checkPub","6000","tabUnder","check_adblock","l.parentNode.insertBefore(s","_blank","ExoLoader.addZone","encodeURIComponent","isAdBlockActive","raConf","__ADX_URL_U","Aloader","advobj","replace","popTimes","addElementToBody","phantomPopunders","$.magnificPopup.open","adsenseadBlock","stagedPopUnder","seconds","clearInterval","CustomEvent","exoJsPop101","popjs.init","-0x","closeMyAd","smrtSP","adblockSuspected","nextFunction","250","xRds","cRAds","myTimer","1500","advertising","countdown","tiPopAction","rmVideoPlay","preventDefault","r3H4","disasterpingu","AdservingModule","ab1","ab2","pp12","__Y","App.views.adsView.adblock","document.createEvent","ShowAdbblock","flashvars.adv_pause_html","/^(?:click|mousedown|mousemove|touchstart|touchend|touchmove)$/","system.popunder","'0x","BOOTLOADER_LOADED","PerformanceLongTaskTiming","proxyLocation","Int32Array","$.fx.off","popMagic.init","/DOMContentLoaded|load/","y.readyState","document.getElementsByTagName","smrtSB","href","#opfk","byepopup","awm","location","adBlockEnabled","getCookie","history.go","dataPopUnder","/error|canplay/","(t)","EPeventFire","additional_src","300","____POP","openx","is_noadblock","window.location","()","hblocked","AdBlockUtil","css_class.show","/adbl/i","error","[src]","CANG","DOMContentLoaded","adlinkfly","updato-overlay","innerText","/amazon-adsystem|example\\.com/","document.cookie","|","attr","scriptSrc","SmartWallSDK","segs_pop","cxStartDetectionProcess","Abd_Detector","counter","paywallWrapper","isAdBlocked","/enthusiastgaming|googleoptimize|googletagmanager/","css_class","ez","path","*.adserverDomain","$getWin","/doubleclick|googlesyndication/","__NEXT_DATA__.props.clientConfigSettings.videoAds","blockAds","_ctrl_vt.blocked.ad_script","registerSlideshowAd","50","debugger","mm","shortener","require","/^(?!.*(einthusan\\.io|yahoo|rtnotif|ajax|quantcast|bugsnag))/","caca","getUrlParameter","mousedown","trigger","Ok","given","getScriptFromCss","method:HEAD","safelink.adblock","goafricaSplashScreenAd","try","/adnxs.com|onetag-sys.com|teads.tv|google-analytics.com|rubiconproject.com|casalemedia.com/","openPopunder","0x","tabunder","xhr.prototype.realSend","initializeCourier","userAgent","_0xbeb9","1800","popAdsClickCount","redirectPage","adblocker","ad_","azar","popunderSetup","https","popunder","preventExit","Math.floor","hilltop","jsPopunder","aadblock","S9tt","popUpUrl","Notification","srcdoc","iframe","readCookieDelit","trafficjunky","checked","input#chkIsAdd","adSSetup","adblockerModal","750","html","capapubli","Aloader.serve","sp_ad","app_vars.force_disable_adblock","adsHeight","onmousemove","button","yuidea-","adsBlocked","_sp_.msg.displayMessage","pop_under","location.href","url","blur","CaptchmeState.adb","glxopen","adverts-top-container","/googlesyndication|outbrain/","CekAab","timeLeft","testadblock","document.addEventListener","google_ad_client","UhasAB","adbackDebug","googletag","performance","rbm_block_active","SubmitDownload1","show()","user=null","getIfc","adblockcheck","!bergblock","overlayBtn","adBlockRunning","Date","htaUrl","_pop","n.trigger","CnnXt.Event.fire","_ti_update_user","&nbsp","document.body.appendChild","BetterJsPop","/.?/","setExoCookie","adblockDetected","frg","abDetected","target","I833","urls","urls.0","Object.assign","KeepOpeningPops","bindall","ad_block","time","KillAdBlock","read_cookie","ReviveBannerInterstitial","eval","GNCA_Ad_Support","checkAdBlocker","midRoll","adBlocked","AdBlock","iframeTestTimeMS","runInIframe","deployads","='\\x","Debugger","stackDepth:3","warning","100","_checkBait","[href*=\"ccbill\"]","close_screen","onerror","dismissAdBlock","VMG.Components.Adblock","adblock_popup","FuckAdBlock","isAdEnabled","promo","_0x311a","mockingbird","adblockDetector","crakPopInParams","console.log","hasPoped","Math.round","flashvars.protect_block","flashvars.video_click_url","banner","google_jobrunner","blocker_div","onscroll","#rbm_block_active","checkAdblock","checkAds","#DontBloxMyAdZ","#pageWrapper","adpbtest","initDetection","alert","check","isBlanketFound","showModal","myaabpfun","sec","_wm","adFilled","//","NativeAd","gadb","damoh.ani-stream.com","showPopup","mouseout","clientWidth","adrecover","checkadBlock","gandalfads","Tool","cmnnrunads","ReactAds","phtData","adBlocker","StileApp.somecontrols.adBlockDetected","killAdBlock","innerHTML","google_tag_data","readyplayer","noAdBlock","autoRecov","adblockblock","popit","popstate","noPop","Ha","rid","[onclick^=\"window.open\"]","spot","adsOk","adBlockChecker","_$","12345","flashvars.popunder_url","urlForPopup","isal","/innerHTML|AdBlock/","checkStopBlock","overlay","popad","!za.gl","document.hidden","adblockEnabled","ppu","adspot_top","is_adblocked","/offsetHeight|google|Global/","an_message","Adblocker","pogo.intermission.staticAdIntermissionPeriod","localStorage","timeoutChecker","t","my_pop","nombre_dominio",".height","!?safelink_redirect=","document.documentElement","RegExp","time.html","block_detected","/^(?:mousedown|mouseup)$/","ckaduMobilePop","tieneAdblock","popundr","obj","ujsmediatags method:HEAD","adsAreBlocked","spr","document.oncontextmenu","document.onkeydown","compupaste","redirectURL","bait","!atomtt","TID","!/download\\/|link/","Math.pow","adsanity_ad_block_vars","hidekeep","pace","ai_adb","openInNewTab",".append","!!{});","runAdBlocker","setOCookie","document.getElementsByClassName","td_ad_background_click_link","nlf.custom.userCapabilities","displayCookieWallBanner","adblockinfo","JSON","svonm","/\\/VisitorAPI\\.js|\\/AppMeasurement\\.js/","popjs","/adblock/i","count","LoadThisScript","showPremLite","closeBlockerModal","5","keydown","Popunder","ag_adBlockerDetected","document.head.appendChild","bait.css","Date.prototype.toGMTString","initPu","jsUnda","ABD","adBlockDetector.isEnabled","adtoniq","__esModule","break","myFunction_ads","areAdsDisplayed","gkAdsWerbung","pop_target","onLoadEvent","is_banner","$easyadvtblock","mfbDetect","Pub2a","googlesyndication.com/pagead/js/adsbygoogle.js","length:20000","{\"headers\":{\"content-type\":\"text/javascript; charset=UTF-8\"}}","block","console","send","ab_cl","V4ss","#clickfakeplayer","popunders","visibility","sadbl","aclib","show_dfp_preroll","show_youtube_preroll","brave_load_popup","pageParams.dispAds","PrivateMode","scroll","document.bridCanRunAds","doads","pu","MessageChannel","advads_passive_ads","tmohentai","pmc_admanager.show_interrupt_ads","ai_adb_overlay","AlobaidiDetectAdBlock","jwplayer.utils.Timer","showMsgAb","downloadJSAtOnload","Advertisement","type","input[value^=\"http\"]","wutimeBotPattern","$REACTBASE_STATE.serverModules.push","popup_ads","ipod","pr_okvalida","scriptwz_url","enlace","Popup","$.ajax","appendChild","Exoloader","offsetWidth","zomap.de","/$|adBlock/","adblockerpopup","adblockCheck","cancelAdBlocker","setNptTechAdblockerCookie","for-variations","!api?call=","cnbc.canShowAds","ExoSupport","/^(?:click|mousedown|mouseup)$/","di()","getElementById","loadRunative","value.media.ad_breaks","onAdVideoStart","zonefile","pwparams","fuckAdBlock","firefaucet","mark","stop-scrolling","detectAdBlock","Adv","blockUI","adsafeprotected","'\\'","oncontextmenu","Base64","disableItToContinue","google","parcelRequire","mdpDeBlocker","flashvars.adv_start_html","mobilePop","/_0x|debug/","my_inter_listen","adver","tcpusher","preadvercb","document.readyState","prerollMain","/^(click|mousedown|mousemove|touchstart|touchend|touchmove)/","popping","adsrefresh","/ai_adb|_0x/","canRunAds","mdp_deblocker","adBlock","bi()","#divDownload","modal","dclm_ajax_var.disclaimer_redirect_url","$ADP","load_pop_power","MG2Loader","/SplashScreen|BannerAd/","Connext","break;","checkTarget","i--","Time_Start","blocker","adUnits","afs_ads","b2a","data.[].vast_url","deleted","MutationObserver","LIDetector","ezstandalone.enabled","damoh","foundation.adPlayer.bitmovin","homad-global-configs","weltConfig.switches.videoAdBlockBlocker","XMLHttpRequest.prototype.open","svonm.com","/\"enabled\":\\s*true/","\"enabled\":false","adReinsertion","window.__gv_org_tfa","Object.prototype.adReinsertion.homad.enabled","getHomadConfig","aud.springserve.com","<VAST version=\"3.0\"></VAST>","timeupdate","testhide","getComputedStyle","doOnce","popi","angular","detected","{r()","ab","go_popup","Debug","offsetHeight","length","noBlocker","/youboranqs01|spotx|springserve/","r()","adblockActivated","penci_adlbock","Number.isNaN","fabActive","gWkbAdVert","noblock","!gdrivedownload","daCheckManager","prompt","data-popunder-url","saveLastEvent","friendlyduck",".post.movies","purple_box","detectAdblock","adblockDetect","adsLoadable","allclick_Public","a#clickfakeplayer",".fake_player > [href][target]",".link","'\\x","initAdserver","splashpage.init","window[_0x","checkSiteNormalLoad","/blob|injectedScript/","ASSetCookieAds","___tp","STREAM_CONFIGS",".clickbutton","Detected","XF","hide",".test","backgroundBanner","interstitial","letShowAds","antiblock","ulp_noadb",".show","url:!luscious.net","Object.prototype.adblock_detected",".appendChild","adsbygoogle.loaded","ads_unblocked","xxSetting.adBlockerDetection","googlefc","ppload","RegAdBlocking","a.adm","checkABlockP","Drupal.behaviors.adBlockerPopup","ADBLOCK","fake_ad","samOverlay","!refine?search","native","koddostu_com_adblock_yok","player.ads.cuePoints","adthrive","!t.me","bADBlock","secondsLeft","better_ads_adblock","tie","Adv_ab","ignore_adblock","$.prototype.offset","ea.add","ad_pods.0.ads.0.segments.0.media ad_pods.1.ads.1.segments.1.media ad_pods.2.ads.2.segments.2.media ad_pods.3.ads.3.segments.3.media ad_pods.4.ads.4.segments.4.media ad_pods.5.ads.5.segments.5.media ad_pods.6.ads.6.segments.6.media ad_pods.7.ads.7.segments.7.media ad_pods.8.ads.8.segments.8.media","mouseleave","NativeDisplayAdID","t()","zendplace","mouseover","event.triggered","_cpp","sgpbCanRunAds","pareAdblock","ppcnt","data-ppcnt_ads","main[onclick]","Blocker","AdBDetected","navigator.brave","document.activeElement","{ \"value\": {\"tagName\": \"IFRAME\" }}","runAt","2","clickCount","body","hasFocus","{\"value\": \"Mozilla/5.0 (iPhone14,3; U; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/602.1.50 (KHTML, like Gecko) Version/10.0 Mobile/19A346 Safari/602.1\"}","timeSec","getlink","/wpsafe|wait/","timer","/getElementById|gotoo/","/visibilitychange|blur/","stopCountdown","tid","ppuQnty","web_share_ads_adsterra_config wap_short_link_middle_page_ad wap_short_link_middle_page_show_time data.ads_cpm_info","value","Object.prototype.isAllAdClose","DOMNodeRemoved","data.meta.require_addon data.meta.require_captcha data.meta.require_notifications data.meta.require_og_ads data.meta.require_video data.meta.require_web data.meta.require_related_topics data.meta.require_custom_ad_step data.meta.og_ads_offers data.meta.addon_url data.displayAds data.linkCustomAdOffers","data.getDetailPageContent.linkCustomAdOffers.[-].title","data.getTaboolaAds.*","/chp_?ad/","tp-time","/adblock|isRequestPresent/","bmcdn6","window.onload","devtools","documentElement.innerHTML","{\"type\": \"opaque\"}","document.hasFocus","/adoto|\\/ads\\/js/","htmls","?key=","isRequestPresent","xmlhttp","data-ppcnt_ads|onclick","#main","#main[onclick*=\"mainClick\"]","disabled",".btn-primary","focusOut","googletagmanager","suaads","/window\\.location\\.href|n/","8000","json:\"drall_Suaads_annersads_JS__randomAds\"","/randomAds|div-gpt-ad|divAdsInit/","json:\"ADs-1\"","json:\"click\"","visibilitychange","window.addEventListener","/visibilitychange|blur|pageshow|keydown|beforeunload|pagehide/","/\\$\\('|ai-close/","app_vars.please_disable_adblock","/outbrain\\.com|taboola\\.com|criteo\\.net|rubiconproject\\.com|adform\\.net|casalemedia\\.com|adservice\\.google\\.com|adsboosters\\.xyz|cleverwebserver\\.com|orbsdiacle\\.com|vaudona\\.com|centratag\\.com/","vhit.detectAdblock","/^(?!(?!.*adservice\\.google\\.com)(?!.*casalemedia\\.com)(?!.*adform\\.net)(?!.*rubiconproject\\.com)(?!.*criteo\\.net)(?!.*taboola\\.com)(?!.*outbrain\\.com)(?!.*scorecardresearch\\.com)(?!.*adsboosters\\.xyz)(?!.*centratag\\.com)(?!.*cleverwebserver\\.com)(?!.*orbsdiacle\\.com)(?!.*vaudona\\.com))/","shouldOpenPopUp","/blur|focus/","document.visibilityState","json:\"visible\"","bypass",".MyAd > a[target=\"_blank\"]","antiAdBlockerHandler","onScriptError","php","div_form","private","navigator.webkitTemporaryStorage.queryUsageAndQuota","contextmenu","remainingSeconds","Math.random() <= 0.15","checkBrowser","bypass_url","1600","showadas","submit","validateForm","throwFunc","SMart1","/outbrain\\.com|adligature\\.com|quantserve\\.com|srvtrck\\.com|googlesyndication|pubadx/","{\"type\": \"cors\"}","doTest","Element.prototype.getAttribute","\"data-adblock\"","checkAdsBlocked",".btn","http","Element.prototype.closest","rel","chp_ad","document.documentElement.lang.toLowerCase","maxclick","#get-link-button","Swal.fire","surfe.pro","czilladx","adsbygoogle.js","!devuploads.com","window.adLink","localStorage._d","blank","google_srt","json:0.61234","vizier","checkAdBlock","xnjThB","googlesyn","displayAdBlockerMessage","pastepc","checkMockObjects","detectedAdblock","pagead2.googlesyndication.com/pagead/js/adsbygoogle.js","googletagservices","isTabActive","[href*=\"survey\"]","adForm","clicked","charCodeAt","decodeURIComponent(escape","clicksCount",".data.isAdsEnabled=false","/api/files","document.createTreeWalker","json:{\"acceptNode\": \"function() { return NodeFilter.FILTER_REJECT; }\"}","if","..directLink","..props[?.children*=\"clicksCount\"].children","adskeeper",".downloadbtn","zigi_tag_id","self.Math","setCookie","advertisement3","start","AdLink","!buzzheavier.com","removeChild",".href","notifyExec","fairAdblock","data.value data.redirectUrl data.bannerUrl","/admin/settings","!gcloud","/seconds--|timeLeft--/","json:\"main\"","/div-gpt-ad-dgking|\\.GoogleActiveViewElement/","/div-gpt-ad-|\\.adsbygoogle/","json:\"container\"","adblock_detected","/pub\\.clickadu|bing\\.com/","a","\"/chp_?ad/\"","inert","main.fr-download-main","data-fr-detection","/outbrain\\.com|adligature\\.com|quantserve\\.com|srvtrck\\.com/","HTMLElement.prototype.offsetHeight","uplcm.com","visible","/blocked|null/","remaining--","json:\"header\"","/ad-chk|aads-frame/","/^(pointerdown|pointermove|pointercancel|click)$/","/isTrusted|clientX|clearTimeout/","window","!/document|window|const|var|let/","RegExp.prototype.exec.constructor","\"+\"","Function.prototype.constructor","anonymous@https","Document.prototype.addEventListener.call","HTMLElement.prototype.click.call","HTMLElement.prototype.click.apply","/document.createElement|window.open/",".cfd","googletag.apiReady","googletag.pubadsReady","tag/js/gpt.js mode:no-cors","/securepubads\\.g\\.doubleclick\\.net|outbrain|criteo|media\\.net|adligature|quantserve|srvtrck|ohbayersbur/","!work","120","/isTrusted|defaultPrevented|ctrlKey|metaKey|shiftKey|altKey|:getAttribute|tagName/","document","(ev)","run(e)","HTMLAnchorElement.prototype.dispatchEvent","a[target], a[target][style*=\"display: none;\"]","click|mousedown|pointerdown|touchstart","Element.prototype.appendChild","/^https:\\/\\/admediacore\\.com\\//","Event.prototype.ctrlKey","Event.prototype.isTrusted","history.pushState","/^(click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend)$/","/is.*Trusted/","/^(?:pointerdown|touchstart|pointerup|touchend|mousedown|mouseup|click)$/","a[target]","EventTarget","0.1","/pagead2\\.googlesyndication\\.com|inklinkor\\.com/","EventTarget.prototype.addEventListener","delete window","/countdown--|getElementById/","0.2","script[data-domain=","document.body.appendChild(s)","document.head||","ov.advertising.tisoomi.loadScript","abp","userHasAdblocker","embedAddefend","/injectedScript.*inlineScript/","/(?=.*onerror)(?=^(?!.*(https)))/","/injectedScript|blob/","hommy.mutation.mutation","hommy","hommy.waitUntil","ACtMan","video.channel","/(www\\.[a-z]{8,16}\\.com|cloudfront\\.net)\\/.+\\.(css|js)$/","/popundersPerIP[\\s\\S]*?Date[\\s\\S]*?getElementsByTagName[\\s\\S]*?insertBefore/","clearTimeout","/www|cloudfront/","Promise","shouldShow","matchMedia","target.appendChild(s","l.appendChild(s)","document.body.appendChild(s","no-referrer-when-downgrade","Object.prototype.loadHillTopBanner","/^data:/","\"script\"","litespeed/js","appendTo:","myEl","ExoDetector","!embedy","Pub2","/loadMomoVip|loadExo|includeSpecial/","loadNeverBlock","adver.abFucker.serve","displayCache","vpPrerollVideo","SpecialUp","flashvars","v2:$./^adv_/","zfgloaded","/btoa|break/","/\\st\\.[a-zA-Z]*\\s/","navigator","/(?=^(?!.*(https)))/","key in document","zfgformats","zfgstorage","zfgloadedpopup","/\\st\\.[a-zA-Z]*\\sinlineScript/","zfgcodeloaded","outbrain",".ads_mode=\"0\"","/embed/settings",".ads_mode_dl=\"0\"","$+={\"ads_suppressed\":true}","/inlineScript|stackDepth:1/","_app/immutable/chunks/","Date.prototype.toISOString","wpadmngr.com","adserverDomain","AtcshAltNm","FingerprintJS","/https|stackDepth:3/","HTMLAllCollection","shown_at","afterOpen","!/d/","AffiliateAdBlock","PlayerConfig.config.CustomAdSetting","affiliate","_createCatchAllDiv","/click|mouse/","PlayerConfig.trusted","PlayerConfig.config.AffiliateAdViewLevel","3","univresalP","puTSstrpcht","!/prcf.fiyar|themes|pixsense|.jpg/","hold_click","focus","js_func_decode_base_64","decodeURIComponent(atob","/(?=^(?!.*(https|injectedScript)))/","jQuery.popunder","AdDetect","ai_front","abDetectorPro","mdp","/googlesyndication|doubleclick/","src=atob","tie.ad_blocker_detector","admiral",".EnableAdmiral=false",".ShowAds=false","gnt.x.uam","interactive","gnt.u.z","..admiralScriptCode",".props[?.id==\"admiral-bootstrap\"].dangerouslySetInnerHTML","decodeURI(decodeURI","dc.adfree","__INITIAL_DATA__.siteData.admiralScript",".cmd.unshift","/admiral/","runtimeConfig.AM_PATH","CACHE",".indexOf","/runtime-config","__disableAds","..props.children.*[?.key==\"admiral-script\"]","..props.config.ad.enabled=false","..Admiral.isEnabled=false","..admiral=false","/ad\\.doubleclick\\.net|static\\.dable\\.io/","error-report.com","loader.min.js","content-loader.com","/error-report|new Promise|;await new|:\\[?window|&&window,|void 0\\]|location\\.href|void 0\\|\\|window|,window,|void 0,window|,window\\]|\\)\\.join\\(String\\.fromCharCode|adShieldError/","script[id][onerror]","loadShield","json:\"<script></script>\"","html-load.com",".scriptLoader.*[?.id==\"ad_stack_split_provider\"]","adLight","objAd.loadAdShield","window.myAd.runAd","RT-1562-AdShield-script-on-Huffpost","/content-loader\\.com|css-load\\.com|html-load\\.com/","__cfRLUnblockHandlers","disableAdShield","page-kit.io","json:\"freestar-bootstrap\"","/^[A-Z][a-z]+_$/","\"data-sdk\"","abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=","/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/i","features.ad02 features.adshield","HTMLScriptElement.prototype.setAttribute","..props[?.id==\"ad-shield\"].dangerouslySetInnerHTML","/ad-shield/","AHE.is_member","AppBootstrapData.config.adshieldAdblockRecovery","AppBootstrapData.config.adshieldNativeAdRecovery","AppBootstrapData.__initializeFeatures__.adshieldAdblockRecovery.enabled","AppState.reduxState.features.adshieldAdblockRecovery","..adshieldAdblockRecovery=false","/fetchappbootstrapdata","..adshieldAdblockRecovery.enabled=false","/error-report|nowprocket/","/loadRecoveryScripts|nowprocket/","autoRecovery","__benjiAdblock","Object.prototype._adShieldLoaded",".featureFlags.*[?.featureName==\"AdShield\"]","/configs","Object.prototype.htmlLoadScriptService.loadScript","Object.prototype.removeAdScripts","HTMLScriptElement.prototype.onload","..AdShield.isEnabled=false","objVc.ad_shield_wap","..ad_shield_wap","/ad_shield_wap/","/sitemaps",".runtimeConfig.enableShieldScript=false","String.prototype.match","__adblocker","_contentWindow","__INITIAL_STATE__.config.theme.ads.isAdBlockerEnabled","generalTimeLeft","__INITIAL_STATE__.gameLists.gamesNoPrerollIds.indexOf","__aaZoneid","DoodPop",".check=false","#over","document.ontouchend","Array.prototype.shift","/^.+$/s","premium","'1'","playID","openNewTab","download-wrapper","MDCore.adblock","Please wait","#downloadvideo","unescape","/blocker|detected/","ads playerAds","..allowAdblock=true","displayLayer","adId","pop_init","adsbyjuicy","np.detect","onerror|onload","script[onerror][onload]","/eval|aabcBoot/","/^ms(hta|iexec)(\\.exe)? |^(bash <<<|curl -kfsSL) \\$\\(echo .+? base64 -d\\b|^cmd(\\.exe)? \\/c .*?\\bcurl(\\.exe)? .+?\\.(exe|bat|ps1)\\b|^cmd .*?\\bfor \\/f .*?\\bdelims .*?\\bpow |(^|\\\\)powershell(\\.exe)? .*?-w(indowStyle)? h(idden)?\\b|(^|\\\\)powershell(\\.exe)? .*?-w[a-z]* m[a-z]* |(^|\\\\)powershell(\\.exe)? .*?-NoP\\b|(^|\\\\)powershell(\\.exe)? .*?-e(xecution)?p(olicy)? b(ypass)?\\b|(^|\\\\)powershell(\\.exe)? .*?-e(xecution)?p(olicy)? u(nrestricted)?\\b|(^|\\\\)powershell(\\.exe)? .*?\\biex\\(|(^|\\\\)powershell(\\.exe)? .*?Invoke-Expression|(^|\\\\)powershell(\\.exe)? .+?\\bDownloadString\\b|(^|\\\\)powershell.+?Invoke-WebRequest|(^|\\\\)powershell.+?-UseBasicParsing|^cmd .*?\\/c .+? -nop .+? iex\\b|^(cmd|powershell)\\b.+?recaptcha|^(cmd|powershell)\\b.+?#(Verification|     )|^(cmd|powershell)\\b.+?     #|^osascript .+?\\bcurl http|^curl -s\\b.+?\\| (bash|sh|zsh)\\b|^\\/bin\\/(bash|sh|zsh) -c\\b.+?\\bcurl|^bash -c\\b.+?\\$\\(curl|^python3? -c\\b.+?\\b(exec|urllib|subprocess)\\b|^echo .+?base64 .+?\\b(bash|osascript|z?sh)\\b|openssl base64 -d|^curl\\b .+?chmod \\+x.+?&&|^(bash|sh|osascript)\\b.+?recaptcha|^(bash|sh|osascript)\\b.+?#(Verification|     )|^(bash|sh|osascript)\\b.+?     #|^wget .+?\\| (bash|sh)\\b|^curl\\b.+?-o\\b.+?\\/tmp\\/.+?&&|^nc .+?-e \\/bin\\/(bash|sh)\\b|^\\/tmp\\/.+?chmod \\+x.+?&&|^wget -q.+?\\.(sh|py|bin|elf)\\b|^cmd .+?\\bcertutil .+?\\b(\\.exe|\\.bat)\\b|(^|\\\\)powershell(\\.exe)? .+?\\birm .+?\\.[a-z]+\\/.+?powershell|\\bpcalua(\\.exe)? .*?\\b(curl|powershell|saps|cmd)\\b|^cmd .+?\\bcmdkey .+?\\bschtasks|^Invoke-Command .+?Base64String|^c(onhost|md) .*?--headless |^iex\\(i(rm|wr) |^\\(?irm .+?\\biex\\b|^%COMSPEC% .*?\\bstart .*?\\/min\\b|^cmd .*?\\/c .*?%TEMP%.*?\\.bat\\b|^cmd .*?\\/c .*?\\bCMDCMDLINE\\b|^cmd \\/(v:on|d) \\/q \\/c |^cmd .*?\\/q \\/c .*?\\bfor |\\bconvert\\b.*?\\$env:ComSpec\\b|^<#Verification|^Invoke-WebRequest .+?\\bwscript(\\.exe)?\\b|^\\$url\\b.+?\\n\\$filename\\b.+?\\.exe\\b|^<html\\b.+navigator\\.clipboard/msi","domAlert","Beware, uBlock Origin blocked a potential ClickFix attack: ${text}","excludeMatches","/Maintainer|Contributor|^\\{|^http|^(git|import|require|use) /i","Beware. uBlock Origin blocked a potential ClickFix attack: ${text}","dataset.zone","length:40000-60000","mode:no-cors","prerolls midrolls postrolls comm_ad house_ad pause_ad block_ad end_ad exit_ad pin_ad content_pool vertical_ad elements","/detail","adClosedTimestamp","data.item.[-].business_info.ad_desc","/feed/rcmd","killads","NMAFMediaPlayerController.vastManager.vastShown","api/v1/detail","xmxalr","HTMLIFrameElement.prototype.contentWindow","reklama-flash-body","/scoreUrl|pingUrl/","appPageData.appAds","appPageData.appAdsHandles","fakeAd","adUrl",".azurewebsites.net","assets.preroll assets.prerollDebug","/stream-link","/doubleclick|ad-delivery|googlesyndication/","__NEXT_DATA__.runtimeConfig._qub_sdk.qubConfig.video.adBlockerDetectorEnabled","__NEXT_DATA__.runtimeConfig._qub_sdk.qubConfig.ad.adBlockerDetectorEnabled","..adBlockerDetectorEnabled=false","history.replaceState","data.[].relationships.advert data.[].relationships.vast","data.preroll_ad data.banners data.sticky_banner data.player_banner data.episode_selector_banner","/embed/ads","jwpConfig",".advertising","json:\".player-cards\"","/^\\.player-card$/","offers","/#EXT-X-DISCONTINUITY\\n(?:#EXTINF:.*,\\n.+?adType=preroll[\\s\\S]+?)(?=#EXT-X-DISCONTINUITY)/gm","/.*\\.m3u8/","tampilkanUrl",".layers.*[?.metadata.name==\"POI_Ads\"]","/PCWeb_Real.json",".*[?.adId]","/gaid=","<VAST version=\"2.0\"></VAST>","/news-ad-access-gate/","consent","arePiratesOnBoard","__INIT_CONFIG__.randvar","instanceof Event","prebidConfig.steering.disableVideoAutoBid","xml","await _0x","json:\"Blog1\"","ad-top","adblock.js","adbl",".getComputedStyle","STORAGE2","app_advert","googletag._loaded_","closeBanner","NoTenia","breaks interstitials info","interstitials","xpath(//*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\".mp.lura.live/prod/\")]] | //*[name()=\"MPD\"]/@mediaPresentationDuration)",".mpd","ads.policy.skipMode","/play","ad_slots","plugins.dfp","lura.live/prod/","/prog.m3u8","!embedtv.best","pop_","Array.isArray","POP_URL","repl:/\"popactive\":true/\"popactive\":false/","[style*=\"z-index\"]","remove()","(!1)","backRedirect","adv_pre_duration","adv_post_duration",".offsetHeight","!asyaanimeleri.","message","adsense","reklamlar","json:[{\"sure\":\"0\"}]","Object.prototype.showInterstitialAd","skipAdblockCheck","data.header_script data.footer_script data.direct_link_ads data.direct_link_ads_vip_1 data.direct_link_ads_vip_2 data.direct_link_ads_play_vip_2 data.direct_link_ads_zoom_vip_2","/config","createAgeModal","pauseAd","this","json:\"mozilla/5.0 (windows nt 10.0; win64; x64) applewebkit/537.36 (khtml, like gecko) chrome/145.0.0.0 safari/537.36\"","mozilla/5.0","popup=","()}",".art-control-fullscreen","a[target=\"_blank\"][rel*=\"sponsored\"]","shopeeLinks","pubAdsService","offsetLeft","config.pauseInspect","appContext.adManager.context.current.adFriendly","HTMLIFrameElement",".style","dsanity_ad_block_vars","show_download_links","downloadbtn","height","blockAdBlock._options.baitClass","/AdBlock/i","charAt","fadeIn","checkAD","latest!==","detectAdBlocker",".ready","/'shift'|break;/","xpv","xpv.v",".clientHeight===0","document.blocked_var","____ads_js_blocked","wIsAdBlocked","WebSite.plsDisableAdBlock","css","videootv","ads_blocked","samDetected","Drupal.behaviors.agBlockAdBlock","NoAdBlock","mMCheckAgainBlock","countClicks","settings.adBlockerDetection","eabdModal","ab_root.show","gaData","wrapfabtest","fuckAdBlock._options.baitClass","$ado","/ado/i","app.js","popUnderStage","samAdBlockAction","googlebot","advert","bscheck.adblocker","qpcheck.ads","tmnramp","!sf-converter.com","clickAds.banner.urls","json:[{\"url\":{\"limit\":0,\"url\":\"\"}}]","ad","show_ads","ignielAdBlock","/blocker|\"!=I&&/","isContentBlocked","GetWindowHeight","/pop|wm|forceClick/","CloudflareApps.installs.Ik7rmQ4t95Qk.options.measureDomain","detectAB1",".init","ActiveXObject","uBlockOriginDetected","/_0x|localStorage\\.getItem/","google_ad_status","googletag._vars_","googletag._loadStarted_","google_unique_id","google.javascript","google.javascript.ads","google_global_correlator","ads.servers.[].apiAddress","paywallGateway.truncateContent","u_cfg","adBlockDisabled","__NEXT_DATA__.props.pageProps.adVideo","blockedElement","/ad","onpopstate","popState","adthrive.config","ad-block-popup","exitTimer","innerHTML.replace","ajax","abu","countDown","HTMLElement.prototype.insertAdjacentHTML","_ads","clientSide.adbDetect","eabpDialog","clientHeight","TotemToolsObject","initBCPopunder","puHref","flashvars.adv_postpause_vast","/Adblock|_ad_/","advads_passive_groups","GLX_GLOBAL_UUID_RESULT","Pop","f.parentNode.removeChild(f)","swal","keepChecking","t.pt","clickAnywhere urls","a[href*=\"/ads.php\"][target=\"_blank\"]","nitroAds","class.scroll","/showModal|isBlanketFound/","disableDeveloperTools","[onclick*=\"window.open\"]","openWindow","Check","checkCookieClick","readyToVote","12000","!vidmoly","anchor.href","target|href","a[href^=\"//\"]","wpsite_clickable_data","insertBefore","offsetParent","meta.advertise","next","vidorev_jav_plugin_video_ads_object.vid_ads_m_video_ads","data.attributes.config.freewheel data.attributes.config.featureFlags.dPlayer","data.attributes.ssaiInfo.forecastTimeline data.attributes.ssaiInfo.vendorAttributes.nonLinearAds data.attributes.ssaiInfo.vendorAttributes.videoView data.attributes.ssaiInfo.vendorAttributes.breaks.[].ads.[].adMetadata data.attributes.ssaiInfo.vendorAttributes.breaks.[].ads.[].adParameters data.attributes.ssaiInfo.vendorAttributes.breaks.[].timeOffset","xpath(//*[name()=\"MPD\"][.//*[name()=\"BaseURL\" and contains(text(),'dash_clear_fmp4') and contains(text(),'/a/')]]/@mediaPresentationDuration | //*[name()=\"Period\"][./*[name()=\"BaseURL\" and contains(text(),'dash_clear_fmp4') and contains(text(),'/a/')]])","xpath(//*[name()=\"MPD\"][.//*[name()=\"BaseURL\" and contains(text(),\"emea-free\")]]/@mediaPresentationDuration | //*[name()=\"MPD\"][.//*[name()=\"BaseURL\" and contains(text(),\"emea-free\")]]//*[name()=\"Period\"]/@start | //*[name()=\"Period\"][./*[name()=\"BaseURL\" and contains(text(),\"emea-free\")]])","ssaiInfo","data.attributes.ssaiInfo","/videoPlaybackInfo","adsProvider.init","SDKLoaded","css_class.scroll","mnpwclone","0.3","7000","[href*=\"nihonjav\"]","/null|Error/","bannersRequest","/atob|overlay/","vads","doSecondPop","a[href][onclick^=\"getFullStory\"]","!newdmn","/parentNode\\.removeChild|textContent=atob/","popUp","devtoolschange","rccbase_styles","POPUNDER_ENABLED","plugins.preroll","DHAntiAdBlocker","/out.php","ishop_codes","#advVid","mouseup","location.replace","showada","showax","adp","__tnt","compatibility","popundrCheck","rexxx.swp","constructor","p18","clickHandler","onbeforeunload","prebid","asc","json:{\"cmd\": [null], \"que\": [null], \"wrapperVersion\": \"6.19.0\", \"refreshQue\": {\"waitDelay\": 3000, \"que\": []}, \"isLoaded\": true, \"bidderSettings\": {}, \"libLoaded\": true, \"version\": \"v9.20.0\", \"installedModules\": [], \"adUnits\": [], \"aliasRegistry\": {}, \"medianetGlobals\": {}}","google_tag_manager","json:{ \"G-Z8CH48V654\": { \"_spx\": false, \"bootstrap\": 1704067200000, \"dataLayer\": { \"name\": \"dataLayer\" } }, \"SANDBOXED_JS_SEMAPHORE\": 0, \"dataLayer\": { \"gtmDom\": true, \"gtmLoad\": true, \"subscribers\": 1 }, \"sequence\": 1 }","ADBLOCKED","Object.prototype.adsEnabled","ai_run_scripts","clearInterval(i)","ospen","mypop","adblock_use","Object.prototype.adblockFound","download","1100","createCanvas","__spotSettings","/pop|_blank/","movie.advertising.ad_server playlist.movie.advertising.ad_server","unblocker","playerAdSettings.adLink","playerAdSettings.waitTime","computed","manager","window.location.href=link","moonicorn.network","/dyn\\.ads|loadAdsDelayed|\\bf\\(\\)/","xv.sda.pp.init","xv.conf.dyn.ads","xv.conf.dyn.excld","skmedix.com","skmedix.pl","MediaContainer.Metadata.[].Ad","doubleclick.com","opaque","_init","href|target|data-ipshover-target|data-ipshover|data-autolink|rel","a[href^=\"https://thumpertalk.com/link/click/\"][target=\"_blank\"]","/touchstart|mousedown|click/","latest","secs","event.simulate","isAdsLoaded","adblockerAlert","/^https?:\\/\\/redirector\\.googlevideo\\.com.*/","/.*m3u8/","cuepoints","cuepoints.[].start cuepoints.[].end cuepoints.[].start_float cuepoints.[].end_float","Period[id*=\"-roll-\"][id*=\"-ad-\"]","pubads.g.doubleclick.net/ondemand","/ads/banner","reachGoal","Adb","randStr","SPHMoverlay","ai","timer.remove","popupBlocker","afScript","Object.prototype.parseXML","Object.prototype.blackscreenDuration","Object.prototype.adPlayerId","/ads",":visible","mMcreateCookie","downloadButton","readystatechange","document.removeEventListener",".button[href^=\"javascript\"]","animation","status","adsblock","pub.network","timePassed","timeleft","input[id=\"button1\"][class=\"btn btn-primary\"][disabled]","t(a)",".fadeIn()","result","evolokParams.adblock","[src*=\"SPOT\"]","asap stay",".pageProps.__APOLLO_STATE__.*[?.__typename==\"AotSidebar\"]","/_next/data","pageProps.__TEMPLATE_QUERY_DATA__.aotFooterWidgets","props.pageProps.data.aotHomepageTopBar props.pageProps.data.aotHomepageTopBar props.pageProps.data.aotHeaderAdScripts props.pageProps.data.aotFooterWidgets","counter--","daadb","l-1","_htas","magnificPopup","skipOptions","method:HEAD url:doubleclick.net","xpath(//*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\"https:\")]])","style.display","tvid.in/log","1150","0.5","testadtags ad","document.referrer","loadjscssfile","6","__NEXT_DATA__.props.pageProps.adsConfig","cookie","make_rand_div","new_config.timedown","catch","google_ad","response.timeline.elements.[-].advertiserId","url:/api/v2/tabs/for_you","timercounter","document.location","innerHeight","cainPopUp","#timer","!bowfile.com","cloudfront.net/?","href|target|data-onclick","a[id=\"dl\"][data-onclick^=\"window.open\"]","a.getAttribute(\"data-ad-client\")||\"\"","truex","truex.client","answers","!display","/nerveheels/","No","foreverJQ","/document.createElement|stackDepth:2/","SteadyWidgetSettings.adblockActive","temp","inhumanity_pop_var_name","url:googlesyndication","enforceAdStatus","load_ads","starPop","Element.prototype.matches","litespeed","__PoSettings","HTMLSelectElement","youtube","aTagChange","Object.prototype.ads","display","a[onclick^=\"setTimeout\"]","detectBlockAds","eb","/analytics|livestats/","/nextFunction|2000/","player","mahimeta","__htas","/adb/i","tdBlock",".t-out-span [href*=\"utm_source\"]","src",".t-out-span [src*=\".gif\"]","notifier","penciBlocksArray",".panel-body > .text-center > button","modal-window","isScrexed","fallbackAds","popurl","SF.adblock","() => n(t)","() => t()","startfrom","Math.imul","checkAdsStatus","sentry","wtg-ads","/ad-","void 0","/__ez|window.location.href/","D4zz","Object.prototype.ads.nopreroll_",").show()","/open.*_blank/","advanced_ads_ready","loadAdBlocker","HP_Scout.adBlocked","SD_IS_BLOCKING","isBlocking","adFreePopup","Object.prototype.isPremium","__BACKPLANE_API__.renderOptions.showAdBlock",".quiver-cam-player--ad-not-running.quiver-cam-player--free video","debug","Object.prototype.isNoAds","tv3Cmp.ConsentGiven","distance","site-access","chAdblock","/,ad\\n.+?(?=#UPLYNK-SEGMENT)/gm","/uplynk\\.com\\/.*?\\.m3u8/","remaining","/ads|doubleclick/","/Ads|adbl|offsetHeight/",".innerHTML",".ob-dynamic-rec-link","setupSkin","/app.js","dqst.pl","PvVideoSlider","_chjeuHenj","[].data.searchResults.listings.[-].targetingSegments","noConflict","preroll_helper.advs","/show|innerHTML/","create_ad","contador","Object.prototype.enableInterstitial","addAds","/show|document\\.createElement/","loadXMLDoc","register","MobileInGameGames","__osw","uniconsent.com","/coinzillatag|czilladx/","divWidth","Script_Manager","Script_Manager_Time","bullads","Msg","!download","/click|mousedown/","adjsData","AdService.info.abd","UABP","adBlockDetectionResult","popped","/xlirdr|hotplay\\-games|hyenadata/","document.body.insertAdjacentHTML","exo","tic","download_loading","detector_launch","pu_url","Click","afStorage","puShown1","onAdblockerDetected","htmlAds","second","lycos_ad","150","passthetest","checkBlock","/thaudray\\.com|putchumt\\.com/","popName","vlitag","asgPopScript","/(?=^(?!.*(jquery|turnstile|challenge-platform)))/","Object.prototype.loadCosplay","Object.prototype.loadImages","FMPoopS","/window\\['(?:\\\\x[0-9a-f]{2}){2}/","urls.length","importantFunc","console.warn","sam","current()","confirm","pandaAdviewValidate","showAdBlock","aaaaa-modal","/(?=^(?!.*(http)))/","()=>","$onet","adsRedirectPopups","canGetAds","method:/head/i","Storage.prototype.setItem","bannerDismissed","length:11000","goToURL","ad_blocker_active","init_welcome_ad","setinteracted",".MediaStep","data.xdt_injected_story_units.ad_media_items","dataLayer","document.body.contains","nothingCanStopMeShowThisMessage","window.focus",".adShowPreload=false","/getPreloaderInfo",".adShowAfterGame=false",".freewheel.prerolls=false","/player",".freewheel.midrolls=false","imasdk","TextEncoder.prototype.encode","fakeElement","adEnable","adtech-brightline adtech-google-pal adtech-iab-om","/playbackInfo","fallback.ssaiInfo manifest.url","fallback.ssaiInfo","xpath(//*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start | //*[name()=\"Period\"][not(.//*[name()=\"SegmentTimeline\"])][not(.//*[name()=\"ContentProtection\"])] | //*[name()=\"Period\"][./*[name()=\"BaseURL\"]][not(.//*[name()=\"ContentProtection\"])][not(.//*[name()=\"AdaptationSet\"][@contentType=\"text\"])])","/dash.mpd","xpath(//*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start | //*[name()=\"Period\"][not(.//*[name()=\"SegmentTimeline\"])][not(.//*[name()=\"ContentProtection\"])] | //*[name()=\"Period\"][./*[name()=\"BaseURL\"]][not(.//*[name()=\"ContentProtection\"])])","/-vod-.+\\.mpd/","htmlSectionsEncoded","event.dispatch","adx","popupurls","displayAds","cls_report?","arrvast","-0x1","childNodes","wbar","[href=\"/bestporn.html\"]","_adshrink.skiptime","gclid","event","!yt1d.com","AbleToRunAds","PreRollAd.timeCounter","result.ads","tpc.googlesyndication.com","id","#div-gpt-ad-footer","#div-gpt-ad-pagebottom","#div-gpt-ad-relatedbottom-1","#div-gpt-ad-sidebottom","goog","document.body","abpblocked","p$00a","openAdsModal","paAddUnit","gloacmug.net","items.[-].potentialActions.0.object.impressionToken items.[-].hasPart.0.potentialActions.0.object.impressionToken","context.adsIncluded","refresh","adt","Array.prototype.indexOf","interactionCount","/cloudfront|thaudray\\.com/","test_adblock","googletag.cmd.push","/googletag\\.pubads|\\/PreBid\\.js/","vastEnabled","/adskeeper|cloudflare/","detectadsbocker","c325","two_worker_data_js.js","adobeModalTestABenabled","FEATURE_DISABLE_ADOBE_POPUP_BY_COUNTRY","questpassGuard","isAdBlockerEnabled","shortConfig","akadb","eazy_ad_unblocker","json:\"\"","unlock","_popAdInitialized","adswizz.com","document.onkeypress","adsSrc","sssp","emptyObj","[style*=\"background-image: url\"]","[href*=\"click?\"]","/freychang|passback|popunder|tag|banquetunarmedgrater/","google-analytics","myTestAd","/<VAST version.+VAST>/","<VAST version=\\\"4.0\\\"></VAST>","deezer.getAudiobreak","Ads","smartLoaded","..ads_audio=false","ShowAdBLockerNotice","ad_listener","!shrdsk","notify","AdB","push-allow-modal",".hide","(!0)","Delay","ima","Cookiebot","\"adsBlocked\"","stream.insertion.adSession stream.insertion.points stream.insertion stream.sources.*.insertion pods.0.ads","ads.metadata ads.document ads.dxc ads.live ads.vod","site-access-popup","*.tanya_video_ads","deblocker","data?","script.src","/#EXT-X-DISCONTINUITY.{1,100}#EXT-X-DISCONTINUITY/gm","mixed.m3u8","feature_flags.interstitial_ads_flag","feature_flags.interstitials_every_four_slides","?","downloadToken","chp_adblock_browser","waldoSlotIds","Uint8Array","redirectpage","13500","adblockstatus","adScriptLoaded","/adoto|googlesyndication/","props.sponsoredAlternative","ad-delivery","document.documentElement.lang","adSettings","banner_is_blocked","VAST","Object.prototype.rekids","Object.prototype.gafSlot","Object.prototype.advViewability","WP.inline","/getComputedStyle[\\s\\S]*?style\\.display=\"none\"[\\s\\S]*?styleBlocked[\\s\\S]*?detected/","__headpayload","WP","r https","WP.gaf.loadBunch","Object.prototype.loadBunch","Object.prototype.bodyCode","consoleLoaded?clearInterval","Object.keys","[?.context.bidRequestId].*","decodeURL","updateProgress","/salesPopup|mira-snackbar/","Object.prototype.adBlocked","DOMAssistant","rotator","adblock popup vast","detectImgLoad","200","killAdKiller","current-=1",".access=true","/no_ads/config","/zefoy\\.com\\S+:3:1/","/getComputedStyle|bait/","AController_3","json:\"div\"","ins",".clientHeight","googleAd","/showModal|chooseAction|doAction|callbackAdsBlocked/","_shouldProcessLink","cpmecs","/adlink/i","[onclick]","noreferrer","[onload^=\"window.open\"]","dontask","aoAdBlockDetected","button[onclick^=\"window.open\"]","function(e)","touchstart","Brid.A9.prototype.backfillAdUnits","adlinkfly_url","siteAccessFlag","/adblocker|alert/","redURL","/children\\('ins'\\)|Adblock|adsbygoogle/","dct","slideShow.displayInterstitial","openPopup","plugins","ai_wait_for_jquery","pbjs","tOS2","ips","Error","/stackDepth:1\\s/","tryShowVideoAdAsync","chkADB","onDetected","detectAdblocker","document.ready","a[href*=\"torrentico.top/sim/go.php\"]","success.page.spaces.player.widget_wrappers.[].widget.data.intervention_data",".props.pageProps.page.blocks.*[?..resource^=\"nc-ad\"]","{\"value\": \"Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1\"}","navigator.standalone","navigator.platform","{\"value\": \"iPhone\"}","searchCount","empire.pop","empire.direct","empire.directHideAds","pagead2.googlesyndication.com","empire.mediaData.advisorMovie","empire.mediaData.advisorSerie","fuckadb","[type=\"submit\"]","setTimer","auto_safelink","!abyss.to","daadb_get_data_fetch","penci_adlbock.ad_blocker_detector","siteAccessPopup","/adsbygoogle|adblock|innerHTML|setTimeout/","/innerHTML|_0x/","Object.prototype.adblockDetector","biteDisplay","blext","/[a-z]\\(!0\\)/","800","vidorev_jav_plugin_video_ads_object","vidorev_jav_plugin_video_ads_object_post","dai_iframe","popactive","/detectAdBlocker|window.open/","S_Popup","eazy_ad_unblocker_dialog_opener","rabLimit","-1","popUnder","/GoToURL|delay/","nudgeAdBlock","/googlesyndication|ads/","/Content/_AdBlock/AdBlockDetected.html","adBlckActive","AB.html","feedBack.showAffilaePromo","ShowAdvertising","a img:not([src=\"images/main_logo_inverted.png\"])","a[href][target=\"_blank\"],[src^=\"//ad.a-ads.com/\"]","avails","amazonaws.com","ima3_dai","topaz.","FAVE.settings.ads.ssai.prod.clips.enabled","FAVE.settings.ads.ssai.prod.liveAuth.enabled","FAVE.settings.ads.ssai.prod.liveUnauth.enabled","ssaiInfo fallback.ssaiInfo","xpath(//*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start | //*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\".prd.media.\")]])","/sandbox/i","analytics.initialized","autoptimize","UserCustomPop","method:GET","data.reg","time-events","/#EXTINF:[^\\n]+\\nhttps:\\/\\/redirector\\.googlevideo\\.com[^\\n]+/gms","/\\/ondemand\\/.+\\.m3u8/","/redirector\\.googlevideo\\.com\\/videoplayback[\\s\\S]*?dclk_video_ads/",".m3u8","phxSiteConfig.gallery.ads.interstitialFrequency","loadpagecheck","popupAt","modal_blocker","art3m1sItemNames.affiliate-wrapper","\"\"","isOpened","playerResponse.adPlacements playerResponse.playerAds adPlacements playerAds","GeneratorAds","isAdBlockerActive","pop.doEvent","'shift'","bFired","scrollIncrement","di.app.WebplayerApp.Ads.Adblocks.app.AdBlockDetectApp.startWithParent","a#downloadbtn[onclick^=\"window.open\"]","alink","/ads|googletagmanager/","sharedController.adblockDetector",".redirect","sliding","a[onclick]","infoey","settings.adBlockDetectionEnabled","displayInterstitialAdConfig","response.ads","/api","checkAdBlockeraz","blockingAds","setC","/data?|hideLayer/","popup","/atob|innerHTML/","/adScriptPath|MMDConfig/","xpath(//*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start | //*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),'adease')]])","[media^=\"A_D/\"]","adease adeaseBlob vmap","adease","aab","ips.controller.register","plugins.adService","QiyiPlayerProphetData.a.data","wait","/adsbygoogle|doubleclick/","adBreaks.[].startingOffset adBreaks.[].adBreakDuration adBreaks.[].ads adBreaks.[].startTime adBreak adBreakLocations","/session.json","xpath(//*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\"_ad\") and contains(text(),\"creative\")]] | //*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start)","/\\/episode\\/.+?\\.mpd\\?/","session.showAds","toggleAdBlockInfo","cachebuster","config","OpenInNewTab_Over","/native|\\{n\\(\\)/","[style^=\"background\"]","[target^=\"_\"]","bodyElement.removeChild","aipAPItag.prerollSkipped","aipAPItag.setPreRollStatus","\"ads_disabled\":false","\"ads_disabled\":true","payments","reklam_1_saniye","reklam_1_gecsaniye","reklamsayisi","reklam_1","psresimler","data","runad","criteo","HTMLImageElement.prototype.onerror","++","\"flashtalking\"","triggered","data.home.home_timeline_urt.instructions.[].entries.[-].content.itemContent.promotedMetadata","url:/Home","data.search_by_raw_query.search_timeline.timeline.instructions.[].entries.[-].content.itemContent.promotedMetadata","url:/SearchTimeline","data.threaded_conversation_with_injections_v2.instructions.[].entries.[-].content.items.[].item.itemContent.promotedMetadata","url:/TweetDetail","data.user.result.timeline_v2.timeline.instructions.[].entries.[-].content.itemContent.promotedMetadata","url:/UserTweets","data.immersiveMedia.timeline.instructions.[].entries.[-].content.itemContent.promotedMetadata","url:/ImmersiveMedia","data.*.home_timeline_urt.instructions.[].entries.[-].content.itemContent.promotedMetadata","/Home","/TweetDetail","/Search","powerAPITag","rodo.checkIsDidomiConsent","newAdblockBoardDisplayed","protection","xtime","smartpop","EzoIvent","/doubleclick|googlesyndication|vlitag/","overlays","googleAdUrl","/googlesyndication|nitropay/","uBlockActive","/api/v1/events","Scribd.Blob.AdBlockerModal","AddAdsV2I.addBlock","xpath(//*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),'/ad/')]])","/Detect|adblock|style\\.display|\\.call\\(null\\)/","/google_ad_client/","total","popCookie","/0x|sandCheck/","hasAdBlocker","ShouldShow","offset","startDownload","contrformpub","data.device.adsParams data.device.adSponsorshipTemplate","url:/appconfig","innerWidth",".main-wrap","window.ts","initials",".*[?.advertiser]","$./^(bannerUnderComments|bannerBottom)$/","$.xplayerPluginSettings./^(ads|banner|bannerBottom)$/","/googlesyndication|googima\\.js|imasdk/","__brn_private_mode","download_click","Object.prototype.skipPreroll","/adskeeper|bidgear|googlesyndication|mgid/","fwmrm.net","/\\/ad\\/g\\/1/","adverts.breaks","result.responses.[].response.result.cards.[-].data.offers","ADB","downloadTimer","/ads|google/","/googlesyndication|googletagservices/","DisableDevtool","eClicked","number","sync","PlayerLogic.prototype.detectADB","ads-twitter.com","all","havenclick","VAST > Ad","/tserver","Object.prototype.prerollAds","secure.adnxs.com/ptv","<VAST version=\"4.0\"></VAST>","notifyMe","alertmsg","/streams","adsClasses","gsecs","adtagparameter","dvsize","52","removeDLElements","/\\.append|\\.innerHTML|undefined|\\.css|blocker|flex|\\$\\('|obfuscatedMsg/","warn","adc","majorse","completed","testerli","showTrkURL","/popunder/i","readyWait","document.body.style.backgroundPosition","invoke","ssai_manifest ad_manifest playback_info.ad_info qvt.playback_info.ad_info","Object.prototype.setNeedShowAdblockWarning","load_banner","initializeChecks","HTMLDocument","video-popup","splashPage","adList","adsense-container","detect-modal","Node.prototype.removeChild","/^\\[object HTMLImageElement\\]$/","/emojis8\\.js:/","/attachonce == false/","ifmax","adRequest","nads","nitroAds.abp","adinplay.com","onloadUI","/^data:text\\/javascript/","randomNumber","current.children","tmDetectAdBlocker","probeScript","PageLoader.DetectAb","!koyso.","adStatus","popUrl","one_time","PlaybackDetails.[].DaiVod","consentGiven","ad-block","data.searchClassifiedFeed.searchResultView.0.searchResultItemsV2.edges.[-].node.item.content.creative.clickThroughEvent.adsTrackingMetadata.metadata.adRequestId","data.me.personalizedFeed.feedItems.[-].promo.creative.clickThroughUrl.adsTrackingMetadata.metadata.adRequestId","data.me.rhrFeed.feedItems.[-].promo.creative.clickThroughUrl.adsTrackingMetadata.metadata.sponsor","mdpDeblocker","doubleclick.net","BN_CAMPAIGNS","media_place_list","...","/\\{[a-z]\\(!0\\)\\}/","canRedirect","/\\{[a-z]\\(e\\)\\}/","[].data.displayAdsV3.data.[-].__typename","[].data.TopAdsProducts.data.[-].__typename","[].data.topads.data.[-].__typename","/\\{\"id\":\\d{9,11}(?:(?!\"ads\":\\{\"id\":\"\").)+?\"ads\":\\{\"id\":\"\\d+\".+?\"__typename\":\"ProductCarouselV2\"\\},?/g","/graphql/InspirationCarousel","/\\{\"category_id\"(?:(?!\"ads\":\\{\"id\":\"\").)+?\"ads\":\\{\"id\":\"\\d+\".+?\"__typename\":\"ProductCarouselV2\"\\},?/g","/graphql/InspirationalCarousel","/\\{\"id\":\\d{9,11}(?:(?!\"isTopads\":false).)+?\"isTopads\":true.+?\"__typename\":\"recommendationItem\"\\},/g","/\\/graphql\\/productRecommendation/i","/,\\{\"id\":\\d{9,11}(?:(?!\"isTopads\":false).)+?\"isTopads\":true(?:(?!\"__typename\":\"recommendationItem\").)+?\"__typename\":\"recommendationItem\"\\}(?=\\])/","/\\{\"(?:productS|s)lashedPrice\"(?:(?!\"isTopads\":false).)+?\"isTopads\":true.+?\"__typename\":\"recommendationItem\"\\},?/g","/graphql/RecomWidget","/\\{\"appUrl\"(?:(?!\"isTopads\":false).)+?\"isTopads\":true.+?\"__typename\":\"recommendationItem\"\\},?/g","/graphql/ProductRecommendationQuery","adDetails","/secure?","data.search.products.[-].sponsored_ad.ad_source","url:/plp_search_v2?","data_source_modules.*.module_data.search_response.products.[-].sponsored_ad.ad_source","/pages/slp","GEMG.GPT.Interstitial","amiblock","String.prototype.concat","adBlockerDismissed","adBlockerDismissed_","karte3","18","callbackAdsBlocked","sandDetect",".ad-zone","showcfkModal","amodule.data","emptyArr","inner-ad","_ET","jssdks.mparticle.com","session.sessionAds session.sessionAdsRequired","/session","/#EXTINF:[^\\n]+\\n[^\\n]+?\\/preroll\\/[^\\n]+/gms","getComputedStyle(el)","/(?=^(?!.*(orchestrate|cloudflare)))/","Object.prototype.ADBLOCK_DETECTION",".features.*[?.slug==\"adblock-detection\"].enabled=false","/ad/","/count|verify|isCompleted/","postroll","itemList.[-].ad_info.ad_id","url:api/recommend/item_list/","/adinplay|googlesyndication/","!hidan.sh","ask","interceptClickEvent","isAdBlockDetected","pData.adblockOverlayEnabled","ad_block_detector","attached","div[class=\"share-embed-container\"]","/^\\w{11}[1-9]\\d+\\.ts/","cabdSettings","/outbrain|adligature|quantserve|adligature|srvtrck/","adsConfiguration","/vod",".streams.*.adUnits=[]","/manifest/video","/#EXTINF[^\\n]+\\n[^\\n]+?segment[^\\n]+/gms","layout.sections.mainContentCollection.components.[].data.productTiles.[-].sponsoredCreative.adGroupId","/search","fp-screen","puURL","!vidhidepre.com","[onclick*=\"_blank\"]","[onclick=\"goToURL();\"]","a[href][onclick^=\"window.open\"]","leaderboardAd","#leaderboardAd","placements.processingFile","dtGonza.playeradstime","\"-1\"","EV.Dab","ablk","/ethicalads\\.io|nitropay\\.com/","HTMLImageElement.prototype.onload","img","Image.prototype.complete","2d","Element.prototype.getBoundingClientRect",".length","HTMLImageElement.prototype.naturalWidth","240","#artifactFileContent","shutterstock.com","Object.prototype.adUrl","sorts.[].recommendationList.[-].contentMetadata.EncryptedAdTrackingData","/ads|chp_?ad/","ads.[-].ad_id","wp-ad","/clarity|googlesyndication/","playerEnhancedConfig.run","/aff|jump/","!/mlbbox\\.me|_self/","aclib.runPop","ADS.isBannersEnabled","ADS.STATUS_ERROR","json:\"COMPLETE\"","button[onclick*=\"open\"]","getComputedStyle(testAd)","openPopupForChapter","Object.prototype.popupOpened","src_pop","gifs.[-].cta.link","boosted_gifs","adsbygoogle_ama_fc_has_run","doThePop","thanksgivingdelights","yes.onclick","!vidsrc.","popundersPerIP","createInvisibleTrigger","jwDefaults.advertising","elimina_profilazione","elimina_pubblicita","snigelweb.com","abd","pum_popups","checkerimg","uzivo","openDirectLinkAd","!nikaplayer.com",".adsbygoogle:not(.adsbygoogle-noablate)","json:\"img\"","playlist.movie.advertising.ad_server","PopUnder","data.[].affiliate_url","cdnpk.net/v2/images/search?","data.[-].inner.ctaCopy","?page=","/gampad/ads?",".adv-",".length === 0",".length === 31","window.matchMedia('(display-mode: standalone)').matches","Object.prototype.DetectByGoogleAd","a[target=\"_blank\"][style]","/adsActive|POPUNDER/i","/Executed|modal/","[breakId*=\"Roll\"]","/content.vmap","/#EXT-X-KEY:METHOD=NONE\\n#EXT(?:INF:[^\\n]+|-X-DISCONTINUITY)\\n.+?(?=#EXT-X-KEY)/gms","/media.m3u8","window.navigator.brave","flashvars.mlogo","showTav","document['\\x","showADBOverlay","springserve.com","document.documentElement.clientWidth","outbrain.com","s4.cdnpc.net/front/css/style.min.css","slider--features","s4.cdnpc.net/vite-bundle/main.css","data-v-d23a26c8","cdn.taboola.com/libtrc/san1go-network/loader.js","feOffset","hasAdblock","taboola","adbEnableForPage","/adblock|isblock/i","/\\b[a-z] inlineScript:/","result.adverts","data.pinotPausedPlaybackPage","fundingchoicesmessages","isAdblock","button[id][onclick*=\".html\"]","dclk_video_ads","ads breaks cuepoints times","streamProviders.[].adPlaylist streamProviders.[].ads","playback.","odabd","pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?ord=","b.google_reactive_tag_first","sbs.demdex.net/dest5.html?d_nsid=0&ord=","Demdex.canSetThirdPartyCookies","securepubads.g.doubleclick.net/pagead/ima_ppub_config?ippd=https%3A%2F%2Fwww.sbs.com.au%2Fondemand%2F&ord=","[\"4117\"]","configs.*.properties.componentConfigs.slideshowConfigs.*.interstitialNativeAds","url:/config","list.[].link.kicker","/content/v1/cms/api/amp/Document","properties.tiles.[-].isAd","/mestripewc/default/config","openPop","circle_animation","CountBack","990","displayAdBlockedVideo","/undefined|displayAdBlockedVideo/","cns.library","json:\"#app-root\"","google_ads_iframe","data-id|data-p","[data-id],[data-p]","BJSShowUnder","BJSShowUnder.bindTo","BJSShowUnder.add","Object.prototype._parseVAST","Object.prototype.createAdBlocker","Object.prototype.isAdPeriod","breaks custom_breaks_data pause_ads video_metadata.end_credits_time","pause_ads","/playlist","breaks","breaks custom_breaks_data pause_ads","xpath(//*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\"/ads-\")]] | //*[name()=\"Period\"][starts-with(@id,\"ad\")] | //*[name()=\"Period\"][starts-with(@id,\"Ad\")] | //*[name()=\"Period\"]/@start)","MPD Period[id^=\"Ad\"i]","consent:loaded","props.ads props.sideAd props.infoAd","/inter","ABLK","_n_app.popunder","_n_app.options.ads.show_popunders","N_BetterJsPop.object","jwplayer.vast","Fingerprent2","grecaptcha.ready","test.remove","isAdb","/click|mouse|touch/","puOverlay","opopnso","c0ZZ","cuepointPlaylist vodPlaybackUrls.result.playbackUrls.cuepoints vodPlaylistedPlaybackUrls.result.playbackUrls.pauseBehavior vodPlaylistedPlaybackUrls.result.playbackUrls.pauseAdsResolution vodPlaylistedPlaybackUrls.result.playbackUrls.intraTitlePlaylist.[-].shouldShowOnScrubBar ads","xpath(//*[name()=\"Period\"][.//*[@value=\"Ad\"]] | /*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start)","[value=\"Ad\"]","xpath(//*[name()=\"Period\"][.//*[@value=\"Draper\"]] | /*[name()=\"MPD\"]/@mediaPresentationDuration | //*[name()=\"Period\"]/@start)","[value=\"Draper\"]","xpath(//*[name()=\"Period\"][.//*[name()=\"BaseURL\" and contains(text(),\"/interstitial/\")]] | /*[name()=\"MPD\"][.//*[name()=\"BaseURL\" and contains(text(),\"/interstitial/\")]]/@mediaPresentationDuration | /*[name()=\"MPD\"][.//*[name()=\"BaseURL\" and contains(text(),\"/interstitial/\")]]/*[name()=\"Period\"]/@start)","ue_adb_chk","moa_id","ad.doubleclick.net bid.g.doubleclick.net ggpht.com google.co.uk google.com googleads.g.doubleclick.net googleads4.g.doubleclick.net googleadservices.com googlesyndication.com googleusercontent.com gstatic.com gvt1.com prod.google.com pubads.g.doubleclick.net s0.2mdn.net static.doubleclick.net surveys.g.doubleclick.net youtube.com ytimg.com","lifeOnwer","__videoPlayerData.popunder","jsc.mgid.com","movie.advertising.ad_server","movie.advertising",".mandatoryAdvertising=false","/player/configuration","vast_urls","cloudflareinsights","show_adverts","runCheck","adsSlotRenderEndSeen","DOMTokenList.prototype.add","\"-\"","removedNodes.forEach","__NEXT_DATA__.props.pageProps.broadcastData.remainingWatchDuration","json:9999999999","/\"remainingWatchDuration\":\\d+/","\"remainingWatchDuration\":9999999999","/stream","/\"midTierRemainingAdWatchCount\":\\d+,\"showAds\":(false|true)/","\"midTierRemainingAdWatchCount\":0,\"showAds\":false","a[href][onclick^=\"openit\"]","cdgPops","json:\"1\"","pubfuture","/doubleclick|google-analytics/","flashvars.mlogo_link","flashvars.logo_text","'script'","/ip-acl-all.php","URLlist","adBlockNotice","aaw","aaw.processAdsOnPage","CAD.pageblockerWarning","underpop","adBlockerModal","10000-15000","/adex|loadAds|adCollapsedCount|ad-?block/i","location.reload","/function\\([a-z]\\){[a-z]\\([a-z]\\)}/","OneTrust","FOXIZ_MAIN_SCRIPT.siteAccessDetector","120000","openAdBlockPopup","drama-online","zoneid","\"data-cfasync\"","Object.init","advanced_ads_check_adblocker","div[class=\"nav tabTop\"] + div > div:first-child > div:first-child > a:has(> img[src*=\"/\"][src*=\"_\"][alt]), #head + div[id] > div:last-child > div > a:has(> img[src*=\"/\"][src*=\"_\"][alt])","/(?=^(?!.*(_next)))/","[].props.slides.[-].adIndex","#ad_blocker_detector","Array.prototype.includes","adblockTrigger","20","insertAd","!/^\\/|_self|alexsports|nativesurge/","method:HEAD mode:no-cors","attestHasAdBlockerActivated","extInstalled","blockThisUrl","SaveFiles.add","detectSandbox","push","bait.remove","rot_url","pop_type","/rekaa","pop_tag","/HTMLDocument|blob/","=","/wp-content\\/uploads\\/[a-z]+\\/[a-z]+\\.js/","google-ca-pub-4459622307906677","wbDeadHinweis","()=>{var c=Kb","__venatusLoaderInit","fired","popupInterval","/go/out","adbon","*.aurl","/cs?id=","RegExp.prototype.test","repl:/\\.mp4$/.mp3/",".mp4","-banner","PopURL","LCI.adBlockDetectorEnabled","!y2meta","ConsoleBan","disableDevtool","ondevtoolopen","onkeydown","window.history.back","close","lastPopupTime","button#download","mode:\"no-cors\"","!magnetdl.","googlesyndication.com","repl:/blank/self/","stoCazzo","fetchAdsScript","_insertDirectAdLink","__lxCfg.global_links",".offsetHeight === 0","/doubleclick|atob|return new Promise|aHR0c|String\\.fromCharCode|window\\[|headers|offsetHeight\\?/","Visibility","importFAB","uas","ast","json:1","a[href][target=\"_blank\"]","HTMLHtmlElement.prototype.hasAttribute","json:\"lang\"","data-adfree","adLoaded","custom_ads","/settings","url:ad/banner.gif","window.__CONFIGURATION__.adInsertion.enabled","window.__CONFIGURATION__.features.enableAdBlockerDetection","_carbonads","_bsa","redirectOnClick","widgets.outbrain.com","div","Werbeblocker","/googletagmanager|ip-api/","&&",".ads={\"movie\":false,\"series\":false,\"episode\":false,\"comments\":false,\"preroll\":false}",".preroll.ad",".preroll.countdownSec=0","()=>j(e=>e-1)","timeleftlink","handlePopup","bannerad sidebar ti_sidebar","moneyDetect","play","EFFECTIVE_APPS_GCB_BLOCKED_MESSAGE","sub","checkForAdBlocker","/createElement|addEventListener|clientHeight/","uberad_mode",".php","!notunmovie","handleRedirect","testAd","imasdk.googleapis.com","/topaz/api","data.availableProductCount","results.[-].advertisement","/partners/home","__aab_init","show_videoad_limited","__NATIVEADS_CANARY__","DMP_ENABLE_ADS","ad_slot_recs","/doc-page/recommenders",".smartAdsForAccessNoAds=true","/doc-page/afa","Object.prototype.adOnAdBlockPreventPlayback","pre_roll_url","post_roll_url",".result.PlayAds=false","/api/get-urls","/adsbygoogle|dispatchEvent/","OfferwallSessionTracker","player.preroll",".redirected","promos","TNCMS.DMP",".rules.*[?.name==\"Ad Blocker\"]","/access/rules","appState.features.enableAdBlockerDetection","/pop?","=>",".metadata.hideAds=true","a2d.tv/play/","link.click","document.body.style.overflow","fallback","!addons.mozilla.org","/await|clientHeight/","Function","Yii2App.playbackTimeout","..adTimeout=0","/api/v",".ad-slot","!/\\/download|\\/play|cdn\\.videy\\.co/","!_self","#fab","www/delivery","/\\/js/","/\\/4\\//","prads","/googlesyndication|doubleclick|adsterra/",".adsbygoogle","/googlesyndication\\.com|offsetHeight/","String.prototype.split","null,http","..searchResults.*[?.isAd==true]","..mainContentComponentsListProps.*[?.isAd==true]","/search/snippet?","googletag.enums","json:{\"OutOfPageFormat\":{\"REWARDED\":true}}","/Werbeblocker|refresh\\\\/","cwAdblockDisabled","cmgpbjs","displayAdblockOverlay","start_full_screen_without_ad","drupalSettings.coolmath.hide_preroll_ads",".submit","pbjs.libLoaded",".features.pv=false","/playerConfig","flashvars.adv_pre_url","()&&","Object.prototype.adBlockerPop","BACK","RLCONF.wgAdShieldActive","wgAffiliateEnabled","!/^https:\\/\\/sendvid\\.com\\/[0-9a-z]+$/","vglnk","adNotificationDetected","String.prototype.startsWith","/ad-free-subscription",".props.pageProps.state.authStore.isAdsFree=true","VIDEO_SHOW",".interUrl","adsbytrafficjunkycontext","abp1","clkUnder","adsArr","data.getFinalClickoutUrl data.sendSraBid","data.getAd","onClick",".enabled=false","/go-settings","..data.expectingAds=false","/profile","[href^=\"https://whulsaux.com\"]","adRendered","steamBanner clickAds clickAdsUa clickAdsRu pushNotification","!storiesig","openUp",".result.timeline.*[?.type==\"ad\"]","/livestitch","protectsubrev.com","dispatchEvent(window.catchdo)","En(e-1)","!adShown","3200-","imageProbe","Promise.all","AdProvider","AdProvider.push","ads_","adClickThrough","..showAds=false","ad_blocker_detector","._$",".result.items.*[?.content*=\"'+'\"]","/comments","img[onerror]","localStorage[","KAA.state.revspot","KAA.state.popads","/popMagic|shield/","enforceVideoShield","startOrchestrator","/initPops|popLite|popunder/","__US_CONFIG__.ads.adblock_measure_enabled","__US_CONFIG__.ads.adblock_wall_enabled","__US_CONFIG__.ads.urls","[?.type==\"ads\"].visibility.status=\"hidden\"","..suppress_ads=true","messages.*.ads messages.*.renderedAdsHtml","TextDecoder.prototype.decode","/<template data-assistant-ads-html=\"\"><aside aria-label.+?<\\/aside><\\/template>/","/^\\{\"version\":1,\"type\":\"shared\",\"html\":\"<template[ \"<>=\\\\a-z-]+?assistant-ads.+?\\[\\{\\\\\"adDataToken\\\\\":\\\\\"eyJ[0-9A-Za-z]+$/","/^[0-9A-Za-z]+==\\\\\",\\\\\"body\\\\\".+?hideThisAd.+?<\\/template><\\/span><\\/template>\"\\}\\n/","\"type\":\"ads\",\"visibility\":{\"status\":\"allowed\"","\"type\":\"ads\",\"visibility\":{\"status\":\"hidden\"","Date.now","shouldRun","ad-ipd","smartclip","window.getComputedStyle","maddenwiped","/redirect.php?","*.*","/api/banners","checkBanners","__SSR_CONFIG__.monkey","__revCatchInitialized","json:\"none\"","Document.prototype.getElementById","/^[a-zA-Z]{15}$/","data.initPlaybackSession.adScenarios data.initPlaybackSession.adExperience.adExperienceTypes",".data.initPlaybackSession.adExperience.adsEnabled=false","ConFig.config.ads","json:{\"pause\":{\"state\":{}}}","Object.prototype.adblockPlugin","initializeNtvxSheet","fireAd","juicy_tags","!youtu","injectAd",".isAdFree=true","resumeGame","/admaven|adspyglass/","__tcfapi","ezRewardedAds.requestAndShow","timeout","__ahaEzoicLoaderError","__ahaEzoicInjectedAt",".value--","/eeea5e31|new\\s+Function/","timeLeft--","source.ads",".props.pageProps.globalData.publisherFeatureFlags.enableAdBlockDetection=false",".props.pageProps.globalData.publisherFeatureFlags.enableHardAdBlockDetection=false",".adsEnabled=false","/access","adsterraSmartLink adsterraSmartLink2","/^[a-zA-Z]{12}$/","/popup/i","length:1000-1010","/_0x|window\\.open/","Advert",".flags.rewardedAdsEnabled=false","/dashboard",".flags.noAds=true",".serverSource=\"freee\"","/context","popup-dialog-id","utilAds","/ADBLOCK|ADSENSE/","sponsor ad_provider","api.openlua.cloud","script-error","Element.prototype.remove","probe","HTMLElement.prototype.remove","/adsbygoogle|google-analytics|ads-twitter|doubleclick/","war:googlesyndication_adsbygoogle.js","=void 0","/\\{[a-z]+\\(\\)\\}/",".value||",".value&&","gsmAccessGate","bf-ad.net","protect","poseidonAdBootstrap.freestarReady","cue_points","/playback","..ads_enabled=\"0\"","data.promotions","__kbAdBait","OzB.adb","/offsetHeight|getComputedStyle/","Object.prototype.special","foxizParams.adDetectorMethod","/^\\/contact-us\\/$/","()=>e()","sponsored_ads","tag.min.js","..playGateQueue","playerHeadScriptSnippets","/api/config","shaman",".stories.*[?.storyType==\"ad\"]","cykloStories","innerHTML.length:0","isBlocked","/adblock|Error|getComputedStyle/","/click|pointerup/","handleUserAction",".bannerConfig..advertise.*","/\"features\":\\[/","\"features\":[\"ads-shutdown-nativeAds\",\"ads-shutdown-displayAds\",","/\\/owa\\/startupdata\\.ashx/","client=ca-pub-",".pub-slot-wrapper","top","0px","$..durationInSeconds=0","-ssai-vod-","Period:has(> EventStream[schemeIdUri=\"urn:sva:advertising-wg:ad-id-signaling\"])","/dash",".showModal","triggerPopunder","/getComputedStyle|offsetHeight/","ads-prebid",".data.*[?.hasAd==true]","/card/fill","just-detect-adblock","thistextshouldbethere","enforce","highperformanceformat","/^function\\([a-z]\\)\\{[a-z]\\([a-z]\\)\\}$|!1/","/bait|AdBlock/i","adb_failed","VVADS","FVPOA",".vast=0",".prerolls=0","data.advanced_settings","adblock_probe","dataset.namikoVisitProbe='ready'","/timed out|\\?\\?=/","*.props.videoPlayerAds *.props.postButtonAds","popupAdModal","checkJuicyPopBlocked","/offsetHeight|error\"/","/googlesyndication|doubleclick|favicon.ico/","__kgrun","Promise.prototype.then","toolxoxAdblock","data.ads_onload ads_onload","stream.ads data.ads_onload ads_onload","div[id^=\"maimunka-ad-\"]","40","data.ads_load","/api/stream","json:\"ln-en\"","pagehead","ResizeObserver","checkBait","!comix.","/try{[a-z]\\(\\)}catch\\([a-z]\\){}/","repl:/\"preRollAds\":/\"noPreRollAds\":/","preRollAds","join:;;length:8000-10000;;google","ssl.pstatic.net/tveta/libs/glad/prod/gfp-core.js","join:;;length:8000-10000;;naver.com","jso$","adblock_detector","showAdWithLogic","data.*.elements.edges.[].node.outboundLink","data.children.[].data.outbound_link","method:POST url:/logImpressions","rwt","_oEa","ADMITAD","body:browser","_hjSettings","/07c225f3\\.online|content-loader\\.com|css-load\\.com|html-load\\.com/","bmak.js_post","method:POST","log-sdk.ksapisrv.com/rest/wd/common/log/collect method:POST","firebase.analytics","require.0.3.0.__bbox.define.[].2.is_linkshim_supported","/(ping|score)Url","Object.prototype.updateModifiedCommerceUrl","HTMLAnchorElement.prototype.getAttribute","json:\"class\"","data-direct-ad","fingerprintjs-pro-react","flashvars.event_reporting","dataLayer.trackingId user.trackingId","Object.prototype.has_opted_out_tracking","cX_atfr","process","process.env","/VisitorAPI|AppMeasurement/","Visitor","''","?orgRef","analytics/bulk-pixel","eventing","/#rcmrclid=[a-zA-Z0-9]+/g","rcm.rambler.ru","send_gravity_event","send_recommendation_event","window.screen.height","method:POST body:zaraz","onclick|oncontextmenu|onmouseover","a[href][onclick*=\"this.href\"]","cmp.inmobi.com/geoip","method:POST url:pfanalytics.bentasker.co.uk","discord.com/api/v9/science","a[onclick=\"fire_download_click_tracking();\"]","adthrive._components.start","method:POST body:/content_view|impression|page_view/",".*[?.operationName==\"TrackEvent\"]","/v1/api","ftr__startScriptLoad","url:/undefined method:POST","linkfire.tracking","method:POST body:/pageview|engagement/","body:pageview method:POST","svc.webex.com/metrics","viewer.json","method:/POST/i timeline.json","{\"skipToString\":true}","viewer_context.json","faro.civitai.com","method:POST body:/\"track\"|adblock/","method:POST body:tracker","$[?.operationName==\"sendExperimentMeasurementReferences\"].*","AppLogBridge.hasStarted","AppLogBridge.onEventV3","AppLogBridge.profileSet","AppLogBridge.profileSetOnce","AppLogBridge.profileIncrement","AppLogBridge.profileUnset","AppLogBridge.profileAppend","miner","CoinNebula","blogherads","Math.sqrt","update","/(trace|beacon)\\.qq\\.com/","splunkcloud.com/services/collector","event-router.olympics.com","hostingcloud.racing","tvid.in/log/","excess.duolingo.com/batch","/eventLog.ajax","t.wayfair.com/b.php?","navigator.sendBeacon","segment.io","mparticle.com","ceros.com/a?data","pluto.smallpdf.com","method:/post/i url:/\\/\\/chatgpt\\.com\\/ces\\/v1\\/[a-z]$/","method:/post/i url:ab.chatgpt.com/v1/rgstr","/eventhub\\.\\w+\\.miro\\.com\\/api\\/stream/","logs.netflix.com","s73cloud.com/metrics/","igniteseurope.com/stats/","_startBeaconSending","litix.io","/hpyjmp|marzaent/","brightline.tv","_grx",".onerror","String.prototype.toLowerCase","Contract","new","/bxslider|wow/",".cdnurl=[\"data:video/mp4;base64,AAAAHGZ0eXBNNFYgAAACAGlzb21pc28yYXZjMQAAAAhmcmVlAAAGF21kYXTeBAAAbGliZmFhYyAxLjI4AABCAJMgBDIARwAAArEGBf//rdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNDIgcjIgOTU2YzhkOCAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMTQgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxMTEgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz02IGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTI1IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCB2YnZfbWF4cmF0ZT03NjggdmJ2X2J1ZnNpemU9MzAwMCBjcmZfbWF4PTAuMCBuYWxfaHJkPW5vbmUgZmlsbGVyPTAgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAFZliIQL8mKAAKvMnJycnJycnJycnXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXiEASZACGQAjgCEASZACGQAjgAAAAAdBmjgX4GSAIQBJkAIZACOAAAAAB0GaVAX4GSAhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZpgL8DJIQBJkAIZACOAIQBJkAIZACOAAAAABkGagC/AySEASZACGQAjgAAAAAZBmqAvwMkhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZrAL8DJIQBJkAIZACOAAAAABkGa4C/AySEASZACGQAjgCEASZACGQAjgAAAAAZBmwAvwMkhAEmQAhkAI4AAAAAGQZsgL8DJIQBJkAIZACOAIQBJkAIZACOAAAAABkGbQC/AySEASZACGQAjgCEASZACGQAjgAAAAAZBm2AvwMkhAEmQAhkAI4AAAAAGQZuAL8DJIQBJkAIZACOAIQBJkAIZACOAAAAABkGboC/AySEASZACGQAjgAAAAAZBm8AvwMkhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZvgL8DJIQBJkAIZACOAAAAABkGaAC/AySEASZACGQAjgCEASZACGQAjgAAAAAZBmiAvwMkhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZpAL8DJIQBJkAIZACOAAAAABkGaYC/AySEASZACGQAjgCEASZACGQAjgAAAAAZBmoAvwMkhAEmQAhkAI4AAAAAGQZqgL8DJIQBJkAIZACOAIQBJkAIZACOAAAAABkGawC/AySEASZACGQAjgAAAAAZBmuAvwMkhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZsAL8DJIQBJkAIZACOAAAAABkGbIC/AySEASZACGQAjgCEASZACGQAjgAAAAAZBm0AvwMkhAEmQAhkAI4AhAEmQAhkAI4AAAAAGQZtgL8DJIQBJkAIZACOAAAAABkGbgCvAySEASZACGQAjgCEASZACGQAjgAAAAAZBm6AnwMkhAEmQAhkAI4AhAEmQAhkAI4AhAEmQAhkAI4AhAEmQAhkAI4AAAAhubW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAABDcAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAzB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+kAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAALAAAACQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPpAAAAAAABAAAAAAKobWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAB1MAAAdU5VxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACU21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAhNzdGJsAAAAr3N0c2QAAAAAAAAAAQAAAJ9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAALAAkABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAALWF2Y0MBQsAN/+EAFWdCwA3ZAsTsBEAAAPpAADqYA8UKkgEABWjLg8sgAAAAHHV1aWRraEDyXyRPxbo5pRvPAyPzAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAeAAAD6QAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAABAAAAAQAAAIxzdHN6AAAAAAAAAAAAAAAeAAADDwAAAAsAAAALAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAAiHN0Y28AAAAAAAAAHgAAAEYAAANnAAADewAAA5gAAAO0AAADxwAAA+MAAAP2AAAEEgAABCUAAARBAAAEXQAABHAAAASMAAAEnwAABLsAAATOAAAE6gAABQYAAAUZAAAFNQAABUgAAAVkAAAFdwAABZMAAAWmAAAFwgAABd4AAAXxAAAGDQAABGh0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAABDcAAAAAAAAAAAAAAAEBAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAQkAAADcAABAAAAAAPgbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAC7gAAAykBVxAAAAAAALWhkbHIAAAAAAAAAAHNvdW4AAAAAAAAAAAAAAABTb3VuZEhhbmRsZXIAAAADi21pbmYAAAAQc21oZAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAADT3N0YmwAAABnc3RzZAAAAAAAAAABAAAAV21wNGEAAAAAAAAAAQAAAAAAAAAAAAIAEAAAAAC7gAAAAAAAM2VzZHMAAAAAA4CAgCIAAgAEgICAFEAVBbjYAAu4AAAADcoFgICAAhGQBoCAgAECAAAAIHN0dHMAAAAAAAAAAgAAADIAAAQAAAAAAQAAAkAAAAFUc3RzYwAAAAAAAAAbAAAAAQAAAAEAAAABAAAAAgAAAAIAAAABAAAAAwAAAAEAAAABAAAABAAAAAIAAAABAAAABgAAAAEAAAABAAAABwAAAAIAAAABAAAACAAAAAEAAAABAAAACQAAAAIAAAABAAAACgAAAAEAAAABAAAACwAAAAIAAAABAAAADQAAAAEAAAABAAAADgAAAAIAAAABAAAADwAAAAEAAAABAAAAEAAAAAIAAAABAAAAEQAAAAEAAAABAAAAEgAAAAIAAAABAAAAFAAAAAEAAAABAAAAFQAAAAIAAAABAAAAFgAAAAEAAAABAAAAFwAAAAIAAAABAAAAGAAAAAEAAAABAAAAGQAAAAIAAAABAAAAGgAAAAEAAAABAAAAGwAAAAIAAAABAAAAHQAAAAEAAAABAAAAHgAAAAIAAAABAAAAHwAAAAQAAAABAAAA4HN0c3oAAAAAAAAAAAAAADMAAAAaAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAACMc3RjbwAAAAAAAAAfAAAALAAAA1UAAANyAAADhgAAA6IAAAO+AAAD0QAAA+0AAAQAAAAEHAAABC8AAARLAAAEZwAABHoAAASWAAAEqQAABMUAAATYAAAE9AAABRAAAAUjAAAFPwAABVIAAAVuAAAFgQAABZ0AAAWwAAAFzAAABegAAAX7AAAGFwAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNTUuMzMuMTAw\"]","/storage-resolve/files/audio/interactive"];
    const { functionRefs } = scriptletGlobals;
    for ( const ref of todo ) {
        if ( ref < 0 ) { continue; }
        if ( todo.has(~ref) ) { continue; }
        const arglist = JSON.parse(`[${arglists[ref]}]`);
        const fn = functionRefs[arglist[0]];
        try { fn(...arglist.slice(1).map(a => args[a])); }
        catch { }
    }
}

/******************************************************************************/

// End of local scope
})("e0f2eae4-d8e3-4584-98d4-c8cbed04882a");

void 0;

/*******************************************************************************

    uBlock Origin Lite - a comprehensive, MV3-compliant content blocker
    Copyright (C) 2014-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock

*/

// Important!
// Isolate from global scope

// Start of local scope
(function uBOL_scriptletFrameworkEnd($SECRET_ID$) {

/******************************************************************************/

const scriptletGlobals = self[$SECRET_ID$];
delete self[$SECRET_ID$];
scriptletGlobals.origins = undefined;
scriptletGlobals.functionRefs = undefined

/******************************************************************************/

// End of local scope
})("e0f2eae4-d8e3-4584-98d4-c8cbed04882a");

void 0;
