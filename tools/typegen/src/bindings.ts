// Copyright (C) 2026 Alexandre Demartin

import type * as TS from 'typescript';

/** Collect lexical names in every scope before accepting an import as the file's sole declaration. */
export function bindings(ts: typeof TS, file: TS.SourceFile, options: TS.CompilerOptions = {}, host: TS.ModuleResolutionHost = ts.sys,
  cache?: TS.ModuleResolutionCache) {
  const names = new Map<string, TS.Node | null>();
  function visit(node: TS.Node) {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
        ts.isDeclarationStatement(node) || ts.isClassExpression(node) || ts.isFunctionExpression(node) ||
        ts.isTypeParameterDeclaration(node) || ts.isImportClause(node) || ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) || ts.isEnumMember(node)) {
      // A quoted enum member also introduces an unqualified name in the enum's initialisers.
      let name: TS.Node | undefined = node.name;
      if (name && ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) name = name.expression;
      if (name && (ts.isIdentifier(name) || (ts.isEnumMember(node) && ts.isStringLiteralLike(name)))) {
        names.set(name.text, names.has(name.text) ? null : node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);

  /** Resolve an import's specifier, or another text in its place, as the compiler would at that import. */
  const resolve = (specifier: TS.StringLiteral, text = specifier.text) => ts.resolveModuleName(text, file.fileName, options, host,
    cache, undefined, ts.getModeForUsageLocation?.(file, specifier, options)).resolvedModule;

  function imported(local: string) {
    const node = names.get(local);
    if (!node || !(ts.isNamespaceImport(node) || ts.isImportSpecifier(node))) return;
    const clause = ts.isNamespaceImport(node) ? node.parent : node.parent.parent, declaration = clause.parent;
    if (!ts.isImportDeclaration(declaration) || declaration.parent !== file || !ts.isStringLiteral(declaration.moduleSpecifier)) return;
    const specifier = declaration.moduleSpecifier;
    return { node, specifier, module: specifier.text, typeOnly: clause.isTypeOnly || (ts.isImportSpecifier(node) && node.isTypeOnly) };
  }
  /** Return the db module supplying this value import. */
  function matches(expression: TS.Expression, name: string) {
    const member = ts.isPropertyAccessExpression(expression), local = member ? expression.expression : expression;
    if (!ts.isIdentifier(local)) return;
    const binding = imported(local.text);
    if (!binding || binding.typeOnly || !['zapatos/db', 'pgcast/db'].includes(binding.module) ||
        !resolve(binding.specifier)?.isExternalLibraryImport) return;
    const valid = member ? !expression.questionDotToken && expression.name.text === name && ts.isNamespaceImport(binding.node) :
      local.text === name && ts.isImportSpecifier(binding.node) && (binding.node.propertyName?.text ?? name) === name;
    return valid ? binding.module : undefined;
  }
  return { imported, matches, resolve };
}
