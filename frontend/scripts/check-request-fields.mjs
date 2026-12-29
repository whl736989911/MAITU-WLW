import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../src', import.meta.url))
const files = ts.sys.readDirectory(root, ['.ts', '.tsx'], ['test/**', '**/*.test.*', '**/*.spec.*'])
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (!/actor_password|\\[ux]/.test(text)) continue
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  function visit(node) {
    // Check field identifiers as well as quoted keys, computed literals and FormData names.
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'actor_password') {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
      console.error(`${file}:${line + 1}:${character + 1}: actor_password is not a business request field`)
      process.exitCode = 1
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
