// Copyright (C) 2026 Alexandre Demartin

import { dirname, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type * as TS from 'typescript';
import { bindings } from './bindings';
import type { CandidateTexts } from './neutralise';
import { neutralise } from './neutralise';

interface Location { file: string; line: number; column: number }
interface Diagnostic extends Location { message: string }
interface Query extends CandidateTexts { name: string; locations: Location[] }

function location(file: string, source?: TS.SourceFile, offset = 0): Location {
  const position = source?.getLineAndCharacterOfPosition(offset);
  return { file, line: (position?.line ?? 0) + 1, column: (position?.character ?? 0) + 1 };
}

const at = ({ file, line, column }: Location) => `${file}:${line}:${column}`;

function rowNames(ts: typeof TS, template: TS.TaggedTemplateExpression) {
  const names = new Set<string>();
  function visit(node: TS.Node) {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeName.text === 'Row' &&
        node.typeArguments?.length === 1) {
      const arg = node.typeArguments[0];
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) names.add(arg.literal.text);
    }
    ts.forEachChild(node, visit);
  }
  const result = template.typeArguments?.[1];
  if (result) visit(result);
  return [...names];
}

interface Template {
  pos: Location;
  name: string;
  sql?: CandidateTexts;
  error?: string;
  ambiguous?: boolean;
}

function sameTexts(a?: CandidateTexts, b?: CandidateTexts) {
  return a?.text === b?.text && isDeepStrictEqual(a?.variants?.texts, b?.variants?.texts);
}

/** Key a path as the compiler compares it: case-folded on a case-insensitive file system. */
export const fileKey = (ts: typeof TS) => (path: string) => ts.sys.useCaseSensitiveFileNames ? resolve(path) : resolve(path).toLowerCase();

/**
 * Find named Row templates using the application's compiler and its project's source files.
 * With programOf, a project's program comes from the caller (a watch keeps them between scans) instead of a new one.
 */
export function scan(ts: typeof TS, project: string, rowsFile: string, programOf?: (file: string) => TS.Program) {
  const projects = new Set<string>(), diagnostics: Diagnostic[] = [], templates = new Map<string, Template>();
  const key = fileKey(ts);
  const rows = key(rowsFile), root = resolve(project), host = {
    ...ts.sys,
    fileExists: (path: string) => key(path) === rows || ts.sys.fileExists(path),
    directoryExists: (path: string) => rows.startsWith(key(path) + sep) || ts.sys.directoryExists(path),
    readFile: (path: string) => ts.sys.readFile(path) ?? (key(path) === rows ? '' : undefined),
  };

  function report(error: TS.Diagnostic, file: string, prefix = '') {
    diagnostics.push({ ...location(file, error.file, error.start), message: prefix + ts.flattenDiagnosticMessageText(error.messageText, '\n') });
  }
  // Compilers can throw on malformed configuration entries or excessively nested source.
  function parse<T>(file: string, read: () => T) {
    try { return read(); } catch (error) {
      diagnostics.push({ ...location(file), message: error instanceof Error ? error.message : String(error) });
    }
  }
  function created(file: string, json: unknown) {
    const parsed = parse(file, () => ts.parseJsonConfigFileContent(json, ts.sys, dirname(file), undefined, file));
    if (!parsed) return;
    for (const error of parsed.errors) report(error, error.file?.fileName ?? file);
    const options = parsed.options, compilerHost = ts.createCompilerHost(options, true), getSourceFile = compilerHost.getSourceFile;
    Object.assign(compilerHost, { fileExists: host.fileExists, directoryExists: host.directoryExists, readFile: host.readFile });
    compilerHost.getSourceFile = (...args) => {
      const [path, target] = args;
      try { return getSourceFile(...args); } catch (error) {
        diagnostics.push({ ...location(path), message: error instanceof Error ? error.message : String(error) });
        return ts.createSourceFile(path, '', target);
      }
    };
    return parse(file, () => ts.createProgram({ rootNames: parsed.fileNames, options, host: compilerHost,
      projectReferences: parsed.projectReferences ?? [] }));
  }
  function readProject(file: string) {
    const id = key(ts.sys.realpath?.(file) ?? file);
    if (projects.has(id)) return;
    projects.add(id);
    const config = parse(file, () => ts.readConfigFile(file, ts.sys.readFile));
    if (!config) return;
    if (config.error) {
      if (file === root && !config.error.file) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
      report(config.error, file);
      return;
    }
    const program = programOf ? parse(file, () => programOf(file)) : created(file, config.config);
    if (!program) return;
    if (programOf) for (const error of program.getConfigFileParsingDiagnostics()) report(error, error.file?.fileName ?? file);
    for (const error of program.getOptionsDiagnostics()) report(error, file);
    // One cache per program: its files share their directories' lookups, as the compiler's own resolution does.
    const cache = ts.createModuleResolutionCache(program.getCurrentDirectory(),
      path => ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase(), program.getCompilerOptions());
    for (const source of program.getSourceFiles()) {
      if (!source.isDeclarationFile && !program.isSourceFileFromExternalLibrary(source)) {
        parse(source.fileName, () => readFile(source, program, file, cache));
      }
    }
    for (const ref of program.getResolvedProjectReferences() ?? []) if (ref) readProject(ref.sourceFile.fileName);
  }

  function readFile(source: TS.SourceFile, program: TS.Program, projectFile: string, cache: TS.ModuleResolutionCache) {
    const file = source.fileName, options = program.getCompilerOptions(), syntax = program.getSyntacticDiagnostics(source)[0];
    const bound = bindings(ts, source, options, host, cache), row = bound.imported('Row');
    // Resolve a specifier in place of another one, keeping the result only when it lands on the output.
    const output = (specifier: TS.StringLiteral, text: string) => {
      const resolved = bound.resolve(specifier, text);
      return resolved && key(resolved.resolvedFileName) === rows ? resolved : undefined;
    };
    // Before TypeScript 5.0 an explicit .ts suffix needs a second resolution without the suffix.
    const target = (specifier: TS.StringLiteral) => bound.resolve(specifier) ??
      (specifier.text.endsWith('.ts') ? output(specifier, specifier.text.slice(0, -3)) : undefined);
    const resolved = row && target(row.specifier);
    const generated = row && ts.isImportSpecifier(row.node) && !row.node.propertyName && resolved && key(resolved.resolvedFileName) === rows;
    let syntaxQuery = '';
    function template(node: TS.TaggedTemplateExpression) {
      const tag = node.tag;
      if (!(ts.isIdentifier(tag) && tag.text === 'sql') && !(ts.isPropertyAccessExpression(tag) && tag.name.text === 'sql')) return;
      const names = rowNames(ts, node);
      if (!names.length) return;
      const [name] = names, label = JSON.stringify(name), start = tag.getStart(source), pos = location(file, source, start);
      if (syntax) {
        if (generated && syntax.start !== undefined && start <= syntax.start && syntax.start < node.end) syntaxQuery = `Query ${label}: `;
        return;
      }
      const current: Template = { pos, name };
      if (generated) {
        const module = bound.matches(tag, 'sql');
        if (names.length > 1) current.error = 'Multiple query names: ' + names.map(n => JSON.stringify(n)).join(', ');
        else if (!module) current.error = `Query ${label} has an unsupported tag: ${tag.getText(source)}.`;
        else {
          try {
            current.sql = neutralise(ts, source, node.template, projectFile, module, callee => bound.matches(callee, 'param'));
          } catch (error) { current.error = `Query ${label}: ${(error as Error).message}`; }
        }
      }
      const id = key(ts.sys.realpath?.(file) ?? file) + ':' + start, previous = templates.get(id);
      if (!previous) templates.set(id, current);
      else if (!sameTexts(previous.sql, current.sql) || previous.error !== current.error) previous.ambiguous = true;
    }
    function visit(node: TS.Node) {
      if (ts.isTaggedTemplateExpression(node)) template(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (syntax) {
      report(syntax, file, syntaxQuery);
      return;
    }
    // An import of the output that does not resolve hides the file's queries, and the write would drop them.
    // It names the output when, with .js in place of its suffix, the compiler resolves it there; one that binds no name is skipped.
    let checked: readonly TS.Diagnostic[] | undefined;
    for (const statement of source.statements) {
      const specifier = ts.isImportDeclaration(statement) && statement.importClause ? statement.moduleSpecifier : undefined;
      if (!specifier || !ts.isStringLiteral(specifier) || target(specifier) ||
          !output(specifier, specifier.text.replace(/(\.[cm]?js|\.ts)?$/, '.js'))) continue;
      const start = specifier.getStart(source), error = (checked ??= program.getSemanticDiagnostics(source)).find(d => d.start === start);
      diagnostics.push({ ...location(file, source, start), message: `Import ${specifier.getText(source)} of the generated queries does not resolve` +
        (error ? `: TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}` : '.') });
    }
  }

  readProject(root);
  const order = (a: Location, b: Location) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column;
  const queries = new Map<string, Query>(), conflicts = new Set<string>();
  for (const { pos, name, sql, error, ambiguous } of [...templates.values()].sort((a, b) => order(a.pos, b.pos))) {
    const label = JSON.stringify(name);
    if (ambiguous) diagnostics.push({ ...pos, message: `Query ${label} resolves differently between projects.` });
    else if (error) diagnostics.push({ ...pos, message: error });
    else if (sql) {
      const previous = queries.get(name);
      if (!previous) queries.set(name, { name, ...sql, locations: [pos] });
      else if (sameTexts(previous, sql)) previous.locations.push(pos);
      else {
        conflicts.add(name);
        diagnostics.push({ ...pos, message: `Query ${label} has different SQL at ${at(previous.locations[0])} and ${at(pos)}.` });
      }
    }
  }
  diagnostics.sort((a, b) => order(a, b) || a.message.localeCompare(b.message));
  return { queries: [...queries.values()].filter(q => !conflicts.has(q.name)),
    diagnostics: diagnostics.filter((d, i) => !i || order(d, diagnostics[i - 1]) || d.message !== diagnostics[i - 1].message) };
}
