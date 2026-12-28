import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { matchesPattern, scanVersionFiles, extractVersionHints, detectMiseTools, formatMiseConfig } from '../scanner.js'
import { allowedVersion } from '../tooling/domain/version-files.js'
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

describe('matchesPattern', () => {
  it('matches exact filenames', () => {
    expect(matchesPattern('package.json')).toBe(true)
    expect(matchesPattern('go.mod')).toBe(true)
    expect(matchesPattern('Cargo.toml')).toBe(true)
    expect(matchesPattern('.nvmrc')).toBe(true)
  })

  it('matches wildcard patterns', () => {
    expect(matchesPattern('myapp.csproj')).toBe(true)
    expect(matchesPattern('lib.cabal')).toBe(true)
    expect(matchesPattern('foo.opam')).toBe(true)
  })

  it('rejects non-matching files', () => {
    expect(matchesPattern('random.txt')).toBe(false)
    expect(matchesPattern('app.js')).toBe(false)
    expect(matchesPattern('main.go')).toBe(false)
  })
})

describe('extractVersionHints', () => {
  it('extracts node version from .nvmrc', () => {
    const files = new Map([['.nvmrc', 'v18.17.0']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '18.17.0', source: '.nvmrc' })
  })

  it('extracts python version', () => {
    const files = new Map([['.python-version', '3.11.4']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'python', version: '3.11.4', source: '.python-version' })
  })

  it('extracts from .tool-versions', () => {
    const files = new Map([['.tool-versions', 'node 20.0.0\npython 3.12.0']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '20.0.0', source: '.tool-versions' })
    expect(hints).toContainEqual({ tool: 'python', version: '3.12.0', source: '.tool-versions' })
  })

  it('extracts node from package.json engines', () => {
    const files = new Map([['package.json', '{"engines": {"node": ">=18"}}']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '18', source: 'package.json' })
  })

  it('extracts go version from go.mod', () => {
    const files = new Map([['go.mod', 'module example\n\ngo 1.21']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'go', version: '1.21', source: 'go.mod' })
  })

  it('extracts rust from rust-toolchain.toml', () => {
    const files = new Map([['rust-toolchain.toml', '[toolchain]\nchannel = "1.75.0"']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'rust', version: '1.75.0', source: 'rust-toolchain.toml' })
  })

  it('deduplicates tools', () => {
    const files = new Map([
      ['.nvmrc', '18'],
      ['package.json', '{"engines": {"node": ">=20"}}']
    ])
    const hints = extractVersionHints(files)
    const nodeHints = hints.filter(h => h.tool === 'node')
    expect(nodeHints.length).toBe(1) // Only first occurrence
  })
})

describe('detectMiseTools', () => {
  const detect = (files: Record<string, string>) => Object.fromEntries(detectMiseTools(new Map(Object.entries(files))).tools)

  it('uses named versions before the defaults', () => {
    expect(detect({ 'package.json': '{"engines":{"node":"^18 || ^20"}}', 'go.mod': 'module x', 'Cargo.toml': 'rust-version = "1.75"' }))
      .toEqual({ node: '18', rust: '1.75', go: '1.23' })
  })

  it('takes the file nearest to the top, then the one that is there for the version', () => {
    expect(detect({ 'api/.nvmrc': 'lts/*', 'examples/package.json': '{"engines":{"node":"14"}}', 'package.json': '{"engines":{"node":">=20"}}', '.nvmrc': '22' }))
      .toEqual({ node: '22' })
    expect(detect({ 'api\\.nvmrc': '14', 'package.json': '{"engines":{"node":">=20"}}' })).toEqual({ node: '20' })
  })

  it('goes on to the next file after a version that no other computer has', () => {
    expect(detect({ '.python-version': 'myenv-3.9', 'pyproject.toml': '[project]\nrequires-python = ">=3.10"' })).toEqual({ python: '3.10' })
    expect(detect({ '.python-version': 'pypy3.10-7.3.12' })).toEqual({ python: 'pypy3.10-7.3.12' })
    expect(detect({ '.ruby-version': 'system', 'Gemfile': 'source "https://rubygems.org"\nruby "3.2.2"' })).toEqual({ ruby: '3.2.2' })
  })

  it.each([
    ['package.json', '{"engines":{"node":"<23"}}', { node: '22' }],
    ['package.json', '{"engines":{"node":">=18 <23"}}', { node: '18' }],
    ['pyproject.toml', 'requires-python = "==3.11.*"', { python: '3.11' }],
    ['pyproject.toml', 'requires-python = "~=3.11.0"', { python: '3.11' }],
    ['pyproject.toml', '[tool.poetry.dependencies]\npython = "^3.9"', { python: '3.9' }],
    ['pyproject.toml', 'requires-python = ">=3"', { python: '3.12' }],
    ['setup.py', 'setup(name="a", python_requires=">=3.8, <3.12")', { python: '3.8' }],
    ['setup.cfg', '[options]\npython_requires = <3.12\n', { python: '3.11' }],
    ['Pipfile', '[requires]\npython_version = "3.10"', { python: '3.10' }],
    ['pom.xml', '<properties><java.version>17</java.version></properties>', { java: 'temurin-17' }],
    ['pom.xml', '<properties><maven.compiler.source>1.8</maven.compiler.source></properties>', { java: 'temurin-8' }],
    ['pom.xml', '<release>${java.version}</release>', { java: 'temurin-21' }],
    ['build.gradle', 'java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }', { java: 'temurin-17' }],
    ['build.gradle', "sourceCompatibility = '11'", { java: 'temurin-11' }],
    ['build.gradle', 'sourceCompatibility = JavaVersion.VERSION_1_8', { java: 'temurin-8' }],
    ['build.gradle.kts', 'kotlin { jvmToolchain(17) }', { java: 'temurin-17' }],
    ['Cargo.toml', '[package]\nedition = "2024"', { rust: 'stable' }],
    ['Cargo.toml', '[package]\nedition = "2021"', { rust: '1.83' }],
    ['.ruby-version', 'ruby-3.3.0', { ruby: '3.3.0' }],
    ['.ruby-version', '3.3.0@web', { ruby: '3.3.0' }],
    ['Gemfile', "ruby '~> 3.2'", { ruby: '3.2' }],
  ])('reads %s with %s', (file, text, tools) => {
    expect(detect({ [file]: text })).toEqual(tools)
  })

  it.each([
    ['^18 || ^20', 1, '18'], ['*', 1, undefined], ['>18', 1, '19'], ['18 - 20', 1, '18'], ['18.x', 1, '18'], ['18.17.0', 1, '18.17.0'],
    ['<23.0.0', 1, '22'], ['<=22.4', 1, '22.4'], ['>=18<21', 1, '18'], ['>=18 <18.5', 1, '18.4'], ['>=18.2.1 <18.5', 1, '18.2.1'],
    ['>=18.0.0-rc.1', 1, '18'], ['>=3.8, !=3.9.1, <4', 2, '3.8'], ['>=3.0,<3.10', 2, '3.0'], ['~> 3.2', 2, '3.2'],
  ] as const)('finds in the range %s (%i places) %s', (range, places, version) => {
    expect(allowedVersion(range, places)).toBe(version)
  })

  it('uses the default version of a tool that only a project file shows', () => {
    expect(detect({ 'package.json': '{}', 'api/requirements.txt': '', 'pom.xml': '' }))
      .toEqual({ node: '24', python: '3.12', java: 'temurin-21' })
    expect(detect({ Makefile: '', '.npmrc': '' })).toEqual({})
  })

  it('reads asdf names, comments and CRLF, and leaves out tools it does not know', () => {
    expect(detect({ '.tool-versions': 'nodejs 20.11.0 # web\r\ngolang 1.22.1\r\npython 3.12 3.11\r\nunknown 1.0\r\n' }))
      .toEqual({ node: '20.11.0', go: '1.22.1', python: '3.12' })
  })

  it.each([['lts/*', 'lts'], ['lts/iron', 'lts/iron'], ['v22.1.0', '22.1.0'], ['node', 'latest']])('writes .nvmrc %s as %s', (text, version) => {
    expect(detect({ '.nvmrc': text })).toEqual({ node: version })
  })

  it.each([
    ['.java-version', '17', 'temurin-17'],
    ['.java-version', '1.8', 'temurin-8'],
    ['.java-version', 'zulu-17', 'zulu-17'],
    ['.sdkmanrc', 'java=17.0.9-tem', 'temurin-17'],
    ['.tool-versions', 'java temurin-21.0.1+12.0.LTS', 'temurin-21.0.1+12.0.LTS'],
  ])('writes java from %s %s as %s', (file, text, version) => {
    expect(detect({ [file]: text })).toEqual({ java: version })
  })

  it.each([
    '{{exec(command="id")}}1', '1"\n[env]\nA="1', 'path:/tmp/1', '../1', '-1', 'myenv',
  ])('never takes %j as a version', text => {
    expect(detect({ '.ruby-version': text })).toEqual({})
    expect(detect({ 'global.json': JSON.stringify({ sdk: { version: text } }) })).toEqual({})
  })

  it('ignores a version that is not text', () => {
    expect(detect({ 'global.json': '{"sdk":{"version":8}}' })).toEqual({})
  })
})

describe('formatMiseConfig', () => {
  it('writes one line per tool', () => {
    expect(formatMiseConfig({ tools: new Map([['node', '20'], ['java', 'temurin-17']]), assumed: new Set() })).toBe('[tools]\nnode = "20"\njava = "temurin-17"\n')
  })

  it('says which versions the project does not name', () => {
    const detected = detectMiseTools(new Map([['package.json', '{}'], ['go.mod', 'go 1.22']]))
    expect([...detected.assumed]).toEqual(['node'])
    expect(formatMiseConfig(detected)).toMatch(/^\[tools\]\ngo = "1\.22"\nnode = "24" # .+\n$/)
  })
})

// ===========================================================================
// scanVersionFiles — filesystem-based tests
// ===========================================================================
describe('scanVersionFiles', () => {
  let testDir: string

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), 'ccc-scanner-test-'))
  })

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true })
  })

  it('finds version files in root directory', () => {
    writeFileSync(join(testDir, 'package.json'), '{"name": "test"}')
    writeFileSync(join(testDir, '.nvmrc'), '18')
    const results = scanVersionFiles(testDir)
    expect(results.has('package.json')).toBe(true)
    expect(results.has('.nvmrc')).toBe(true)
  })

  it('returns relative paths', () => {
    writeFileSync(join(testDir, 'package.json'), '{}')
    const results = scanVersionFiles(testDir)
    expect(results.has('package.json')).toBe(true)
    // Should NOT have absolute path
    const keys = [...results.keys()]
    expect(keys.every(k => !k.startsWith('/'))).toBe(true)
  })

  it('scans subdirectories', () => {
    mkdirSync(join(testDir, 'subdir'))
    writeFileSync(join(testDir, 'subdir', 'go.mod'), 'module test\n\ngo 1.21')
    const results = scanVersionFiles(testDir)
    expect(results.has(join('subdir', 'go.mod'))).toBe(true)
    expect(Object.fromEntries(detectMiseTools(results).tools)).toEqual({ go: '1.21' })
  })

  it('skips node_modules directory', () => {
    mkdirSync(join(testDir, 'node_modules'))
    writeFileSync(join(testDir, 'node_modules', 'package.json'), '{}')
    const results = scanVersionFiles(testDir)
    expect(results.size).toBe(0)
  })

  it('skips .git directory', () => {
    mkdirSync(join(testDir, '.git'))
    writeFileSync(join(testDir, '.git', 'package.json'), '{}')
    const results = scanVersionFiles(testDir)
    expect(results.size).toBe(0)
  })

  it('skips hidden directories', () => {
    mkdirSync(join(testDir, '.hidden'))
    writeFileSync(join(testDir, '.hidden', 'package.json'), '{}')
    const results = scanVersionFiles(testDir)
    expect(results.size).toBe(0)
  })

  it('respects maxDepth', () => {
    mkdirSync(join(testDir, 'a', 'b', 'c', 'd'), { recursive: true })
    writeFileSync(join(testDir, 'a', 'b', 'c', 'd', 'package.json'), '{}')
    // maxDepth=3 means depth 0,1,2,3 — d is at depth 4
    const results = scanVersionFiles(testDir, testDir, 0, 3)
    expect(results.size).toBe(0)
  })

  it('finds files within maxDepth', () => {
    mkdirSync(join(testDir, 'a', 'b'), { recursive: true })
    writeFileSync(join(testDir, 'a', 'b', 'package.json'), '{}')
    const results = scanVersionFiles(testDir, testDir, 0, 3)
    expect(results.size).toBe(1)
  })

  it('skips files larger than 100KB', () => {
    const bigContent = 'x'.repeat(101 * 1024)
    writeFileSync(join(testDir, 'package.json'), bigContent)
    const results = scanVersionFiles(testDir)
    expect(results.size).toBe(0)
  })

  it('ignores non-matching files', () => {
    writeFileSync(join(testDir, 'main.ts'), 'console.log("hello")')
    writeFileSync(join(testDir, 'README.md'), '# Test')
    const results = scanVersionFiles(testDir)
    expect(results.size).toBe(0)
  })

  it('returns empty map for non-existent directory', () => {
    const results = scanVersionFiles('/tmp/nonexistent-ccc-test-dir-12345')
    expect(results.size).toBe(0)
  })

  it('matches wildcard patterns like *.csproj', () => {
    writeFileSync(join(testDir, 'MyApp.csproj'), '<Project />')
    const results = scanVersionFiles(testDir)
    expect(results.has('MyApp.csproj')).toBe(true)
  })
})

// ===========================================================================
// extractVersionHints — additional edge cases
// ===========================================================================
describe('extractVersionHints — additional cases', () => {
  it('extracts ruby version from .ruby-version', () => {
    const files = new Map([['.ruby-version', '3.2.2']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'ruby', version: '3.2.2', source: '.ruby-version' })
  })

  it('extracts java version from .java-version with temurin prefix', () => {
    const files = new Map([['.java-version', '17']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'java', version: 'temurin-17', source: '.java-version' })
  })

  it('extracts java from .sdkmanrc', () => {
    const files = new Map([['.sdkmanrc', 'java=21.0.1-tem\ngradle=8.5']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'java', version: '21.0.1-tem', source: '.sdkmanrc' })
  })

  it('extracts node from .node-version', () => {
    const files = new Map([['.node-version', 'v20.11.0']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '20.11.0', source: '.node-version' })
  })

  it('extracts terraform from .terraform-version', () => {
    const files = new Map([['.terraform-version', '1.6.4']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'terraform', version: '1.6.4', source: '.terraform-version' })
  })

  it('extracts rust from plain rust-toolchain file', () => {
    const files = new Map([['rust-toolchain', 'stable']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'rust', version: 'stable', source: 'rust-toolchain' })
  })

  it('extracts rust from Cargo.toml rust-version', () => {
    const files = new Map([['Cargo.toml', '[package]\nname = "myapp"\nrust-version = "1.70"']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'rust', version: '1.70', source: 'Cargo.toml' })
  })

  it('extracts python from pyproject.toml requires-python', () => {
    const files = new Map([['pyproject.toml', '[project]\nrequires-python = ">=3.11"']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'python', version: '3.11', source: 'pyproject.toml' })
  })

  it('extracts dotnet from global.json', () => {
    const files = new Map([['global.json', '{"sdk": {"version": "8.0.100"}}']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'dotnet', version: '8.0.100', source: 'global.json' })
  })

  it('extracts node from volta.json', () => {
    const files = new Map([['volta.json', '{"node": "v20.10.0"}']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '20.10.0', source: 'volta.json' })
  })

  it('extracts node from .volta.json', () => {
    const files = new Map([['.volta.json', '{"node": "18.19.0"}']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '18.19.0', source: '.volta.json' })
  })

  it('handles invalid JSON in package.json gracefully', () => {
    const files = new Map([['package.json', 'not valid json']])
    const hints = extractVersionHints(files)
    expect(hints).toHaveLength(0)
  })

  it('handles invalid JSON in volta.json gracefully', () => {
    const files = new Map([['volta.json', '{broken']])
    const hints = extractVersionHints(files)
    expect(hints).toHaveLength(0)
  })

  it('handles invalid JSON in global.json gracefully', () => {
    const files = new Map([['global.json', 'nope']])
    const hints = extractVersionHints(files)
    expect(hints).toHaveLength(0)
  })

  it('handles package.json without engines field', () => {
    const files = new Map([['package.json', '{"name": "test"}']])
    const hints = extractVersionHints(files)
    expect(hints).toHaveLength(0)
  })

  it('handles empty .tool-versions file', () => {
    const files = new Map([['.tool-versions', '']])
    const hints = extractVersionHints(files)
    expect(hints).toHaveLength(0)
  })

  it('handles subdirectory paths correctly', () => {
    const files = new Map([['frontend/.nvmrc', 'v22']])
    const hints = extractVersionHints(files)
    expect(hints).toContainEqual({ tool: 'node', version: '22', source: 'frontend/.nvmrc' })
  })

  it('strips v prefix from .nvmrc', () => {
    const files = new Map([['.nvmrc', 'v18.17.0']])
    const hints = extractVersionHints(files)
    expect(hints[0].version).toBe('18.17.0')
  })

  it('handles .nvmrc without v prefix', () => {
    const files = new Map([['.nvmrc', '20']])
    const hints = extractVersionHints(files)
    expect(hints[0].version).toBe('20')
  })
})
