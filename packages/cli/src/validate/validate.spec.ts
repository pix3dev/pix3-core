// @vitest-environment node
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { runValidate } from './command.ts';
import { DIAGNOSTIC_CODES, type Diagnostic } from './diagnostics.ts';
import { scanExportNames } from '../script-rule.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import { runSliceCli } from '../slice/command.ts';
import { validateProject, type ValidateOptions, type ValidateReport } from './validate.ts';

/**
 * One fixture per diagnostic code. Each fixture is a tiny project written to a temp folder, and
 * each test asserts the code fires where it should (and, for the easily-confused ones, that a
 * near-miss does NOT fire it). `covers every code` at the end fails when a code is added to
 * `DIAGNOSTIC_CODES` without a fixture here.
 */

const scratch = mkdtempSync(join(tmpdir(), 'pix3-validate-fixtures-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
const covered = new Set<string>();

const MANIFEST =
  'version: 1.0.0\nprojectType: 2d\ntargetPlatform: mobile\nmetadata:\n  projectName: Fixture\n';
const PNG = 'not really a png';

/** A scene with the given root-node YAML (already indented as list items under `root:`). */
const scene = (rootItems: string, header = 'version: 1.0.0\n'): string =>
  `${header}root:\n${rootItems}`;

const SCRIPT_SPINNER = `import { Script } from '@pix3/runtime';

export class Spinner extends Script {
  speed = 1;
  static getPropertySchema() {
    return {
      nodeType: 'Spinner',
      properties: [
        {
          name: 'speed',
          type: 'number' as const,
          getValue: (c: unknown) => (c as Spinner).speed,
          setValue: (c: unknown, v: unknown) => {
            (c as Spinner).speed = Number(v);
          },
        },
      ],
    };
  }
}
`;

const makeProject = (files: Record<string, string>): string => {
  const root = join(scratch, `p${counter++}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'pix3project.yaml'), MANIFEST);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
};

const run = async (
  files: Record<string, string>,
  options: Omit<ValidateOptions, 'projectRoot'> = {}
): Promise<ValidateReport> => validateProject({ projectRoot: makeProject(files), ...options });

/** Diagnostics with `code`, recorded as covered. */
const find = (report: ValidateReport, code: string): Diagnostic[] => {
  covered.add(code.startsWith('W_RENDERABILITY_') ? 'W_RENDERABILITY' : code);
  return report.diagnostics.filter(d => d.code === code);
};

const codesOf = (report: ValidateReport): string[] => report.diagnostics.map(d => d.code);

describe('level 1: structure', () => {
  it('E_YAML: the file does not parse', async () => {
    const report = await run({ 'scenes/a.pix3scene': 'root: [\n' });
    expect(find(report, 'E_YAML')).toHaveLength(1);
    expect(report.errorCount).toBe(1);
  });

  it('E_YAML names the line and column, and says to quote a value with ": " (core-tests/game12)', async () => {
    const report = await run({
      'scenes/a.pix3scene':
        'version: 1.0.0\nmetadata:\n  description: Gem Rush: the board\nroot: []\n',
    });
    const [error] = find(report, 'E_YAML');
    expect(error.line).toBe(3);
    expect(error.message).toMatch(/\(column \d+\)/);
    expect(error.fix).toContain('must be quoted');
  });

  it('W_EMPTY_CHILDREN: `children:` with nothing under it, the indentation slip (core-tests/game15)', async () => {
    const report = await run({
      'scenes/a.pix3scene': [
        'version: 1.0.0',
        'root:',
        '  - id: design-area',
        '    type: Group2D',
        '    name: Design Area',
        '    children:',
        '  - id: hud',
        '    type: Group2D',
        '    name: HUD',
        '    children: []',
        '',
      ].join('\n'),
    });
    const [warning] = find(report, 'W_EMPTY_CHILDREN');
    expect(warning).toMatchObject({ nodeId: 'design-area', line: 6 });
    expect(warning.fix).toContain('indent');
    expect(find(report, 'W_EMPTY_CHILDREN')).toHaveLength(1); // `children: []` is fine
  });

  it('W_EXPANDED_ARRAY: one warning per file for arrays / vectors written one item per line', async () => {
    const report = await run({
      'scenes/a.pix3scene': [
        'version: 1.0.0',
        'root:',
        '  - id: a',
        '    type: Node3D',
        '    groups:',
        '      - enemy',
        '      - boss',
        '    properties:',
        '      transform:',
        '        position:',
        '          - 0',
        '          - 1',
        '          - 0',
        '        scale: [1, 1, 1]',
        '    children: []',
        '',
      ].join('\n'),
      'scenes/b.pix3scene': scene(
        '  - id: b\n    type: Node3D\n    properties:\n      transform:\n        position: [0, 1, 0]\n'
      ),
    });
    const warnings = find(report, 'W_EXPANDED_ARRAY');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      file: 'scenes/a.pix3scene',
      path: 'root[0].groups',
      line: 6,
    });
    expect(warnings[0].message).toMatch(/^2 array/);
    expect(warnings[0].fix).toContain('[0, 1, 0]');
    expect(report.errorCount).toBe(0);
  });

  it('E_SHAPE: the shapes the loader accepts silently or crashes on', async () => {
    const report = await run({
      'scenes/object-root.pix3scene': 'version: 1.0.0\nroot: { a: 1 }\n',
      'scenes/scalar.pix3scene': 'hello\n',
      'scenes/no-root.pix3scene': 'version: 1.0.0\n',
      'scenes/nodes.pix3scene': scene(
        [
          '  - type: Node2D', // no id
          '  - id: b',
          '    type: Node2D',
          '    properties: abc',
          '  - id: c',
          '    type: Node2D',
          '    children: { x: 1 }',
          '  - id: d',
          '    type: Node2D',
          '    position: [1, 2]', // a property written at node level
          '    components:',
          '      - config: { speed: 1 }', // component without type
        ].join('\n') + '\n'
      ),
    });
    const shape = find(report, 'E_SHAPE');
    const byFile = (file: string) => shape.filter(d => d.file === file);
    expect(byFile('scenes/object-root.pix3scene')[0]?.message).toMatch(/root: must be a list/);
    expect(byFile('scenes/scalar.pix3scene')).toHaveLength(1);
    expect(byFile('scenes/no-root.pix3scene')[0]?.message).toMatch(/no root/);
    const nodes = byFile('scenes/nodes.pix3scene').map(d => d.path);
    expect(nodes).toEqual(
      expect.arrayContaining([
        'root[0]',
        'root[1].properties',
        'root[2].children',
        'root[3].position',
        'root[3].components[0]',
      ])
    );
    // Line numbers point at the offending key.
    expect(byFile('scenes/nodes.pix3scene').find(d => d.path === 'root[3].position')?.line).toBe(
      12
    );
  });

  it('E_SHAPE: children/components on an instance node are ignored by the loader', async () => {
    const report = await run({
      'scenes/prefab.pix3scene': scene('  - id: p\n    type: Node2D\n'),
      'scenes/main.pix3scene': scene(
        '  - id: i\n    instance: res://scenes/prefab.pix3scene\n    children:\n      - id: k\n        type: Node2D\n'
      ),
    });
    expect(find(report, 'E_SHAPE').map(d => d.path)).toEqual(['root[0].children']);
  });

  it('E_DUPLICATE_ID', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    children:\n      - id: a\n        type: Group2D\n'
      ),
    });
    expect(find(report, 'E_DUPLICATE_ID')).toMatchObject([
      { nodeId: 'a', path: 'root[0].children[0].id' },
    ]);
  });

  it('W_LEGACY_VERSION: missing or non-current version', async () => {
    const report = await run({
      'scenes/old.pix3scene': scene('  - id: a\n    type: Node2D\n', 'version: 0.9.0\n'),
      'scenes/none.pix3scene': scene('  - id: a\n    type: Node2D\n', ''),
      'scenes/ok.pix3scene': scene('  - id: a\n    type: Node2D\n'),
    });
    expect(find(report, 'W_LEGACY_VERSION').map(d => d.file)).toEqual([
      'scenes/none.pix3scene',
      'scenes/old.pix3scene',
    ]);
    expect(report.errorCount).toBe(0);
  });
});

describe('level 1: node types and properties', () => {
  it('E_UNKNOWN_NODE_TYPE with the nearest name, and Layout2D', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene('  - id: a\n    type: Sprit2D\n  - id: b\n    type: Layout2D\n'),
    });
    const [typo, layout] = find(report, 'E_UNKNOWN_NODE_TYPE');
    expect(typo).toMatchObject({ nodeId: 'a', fix: 'type: Sprite2D' });
    expect(typo.message).toContain('Did you mean "Sprite2D"?');
    expect(layout.message).toMatch(/Layout2D is no longer supported/);
  });

  it('W_TYPE_CASE: a case variant or alias loads but is not canonical', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: sprite2d\n  - id: b\n    type: Node3D\n    children:\n      - id: c\n        type: DirectionalLight\n'
      ),
    });
    expect(find(report, 'W_TYPE_CASE').map(d => d.fix)).toEqual([
      'type: Sprite2D',
      'type: DirectionalLightNode',
    ]);
    expect(report.errorCount).toBe(0);
  });

  it('E_UNKNOWN_PROPERTY: unknown, relocated, node-level and nested keys', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        [
          '  - id: rect',
          '    type: ColorRect2D',
          '    properties:',
          '      widht: 10', // typo
          '      name: Oops', // node-level key under properties
          '      horizontalAlign: center', // lives at layout.horizontalAlign
          '      transform:',
          '        positon: [1, 2]', // nested typo
          '  - id: mesh',
          '    type: GeometryMesh',
          '    properties:',
          '      color: "#ff0000"', // lives at material.color
          '      material:',
          '        color: "#00ff00"', // correct
        ].join('\n') + '\n'
      ),
    });
    const unknown = find(report, 'E_UNKNOWN_PROPERTY');
    expect(unknown.map(d => d.path)).toEqual([
      'root[0].properties.widht',
      'root[0].properties.name',
      'root[0].properties.horizontalAlign',
      'root[0].properties.transform.positon',
      'root[1].properties.color',
    ]);
    expect(unknown[0].fix).toBe('did you mean width?');
    expect(unknown[2].fix).toBe('move it to properties.layout.horizontalAlign');
    expect(unknown[3].fix).toBe('did you mean transform.position?');
    expect(unknown[4].fix).toBe('move it to properties.material.color');
  });

  it('a GeometryMesh takes opacity and blending under material, in range', async () => {
    const mesh = (id: string, properties: string) =>
      `  - id: ${id}\n    type: GeometryMesh\n    properties: { ${properties} }\n`;
    const report = await run({
      'scenes/a.pix3scene': scene(
        mesh('good', 'material: { opacity: 0.4, blending: additive }') +
          mesh('flat', 'opacity: 0.4') +
          mesh('bad', 'material: { opacity: 4, blending: multiply }')
      ),
    });
    expect(report.diagnostics.filter(d => d.nodeId === 'good')).toEqual([]);
    expect(report.diagnostics.find(d => d.nodeId === 'flat')?.fix).toBe(
      'move it to properties.material.opacity'
    );
    expect(report.diagnostics.filter(d => d.nodeId === 'bad').map(d => d.path)).toEqual([
      'root[2].properties.material.blending',
      'root[2].properties.material.opacity',
    ]);
  });

  it('W_PROPERTY_RANGE: a shadow map or a shadow distance too small to draw', async () => {
    const light = (type: string, properties: string) =>
      `  - id: ${type}\n    type: ${type}\n    properties: { ${properties} }\n`;
    const report = await run({
      'scenes/a.pix3scene': scene(
        light('DirectionalLightNode', 'shadowCameraFar: 0, shadowMapSize: -5') +
          light('SpotLightNode', 'shadowMapSize: 0') +
          light('PointLightNode', 'shadowMapSize: 64')
      ),
    });
    expect(
      find(report, 'W_PROPERTY_RANGE')
        .map(d => d.path)
        .sort()
    ).toEqual([
      'root[0].properties.shadowCameraFar',
      'root[0].properties.shadowMapSize',
      'root[1].properties.shadowMapSize',
    ]);
  });

  it('W_WRITE_ONLY_PROPERTY: saved by the editor, not read back (Label2D.texturePath)', async () => {
    const report = await run({
      'sprites/skin.png': PNG,
      'scenes/a.pix3scene': scene(
        '  - id: l\n    type: Label2D\n    properties:\n      label: Hi\n      texturePath: res://sprites/skin.png\n'
      ),
    });
    expect(find(report, 'W_WRITE_ONLY_PROPERTY')).toMatchObject([{ nodeId: 'l' }]);
    expect(report.errorCount).toBe(0);
  });

  it('W_LEGACY_KEY: read-compat spellings', async () => {
    const report = await run({
      'sprites/a.png': PNG,
      'scenes/a.pix3scene': scene(
        [
          '  - id: s',
          '    type: Sprite2D',
          '    properties:',
          '      texturePath: res://sprites/a.png',
          '  - id: n',
          '    type: Node3D',
          '    properties:',
          '      transform:',
          '        translate: [1, 2, 3]',
        ].join('\n') + '\n'
      ),
    });
    expect(find(report, 'W_LEGACY_KEY').map(d => d.fix)).toEqual([
      'rename to texture',
      'rename to transform.position',
    ]);
    expect(report.errorCount).toBe(0);
  });

  it('E_PROPERTY_TYPE: wrong value types, disk form included', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        [
          '  - id: r',
          '    type: ColorRect2D',
          '    properties:',
          '      width: wide',
          '      color: 123',
          '      transform:',
          '        position: [1]',
          '      layout:',
          '        enabled: "yes"',
        ].join('\n') + '\n'
      ),
    });
    expect(find(report, 'E_PROPERTY_TYPE').map(d => d.path)).toEqual([
      'root[0].properties.width',
      'root[0].properties.color',
      'root[0].properties.transform.position',
      'root[0].properties.layout.enabled',
    ]);
  });

  it('E_PROPERTY_RANGE: the schema validation rule; W_PROPERTY_RANGE: outside the inspector range', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        [
          '  - id: cam',
          '    type: Camera3D',
          '    properties:',
          '      fov: -5',
          '  - id: title',
          '    type: Label2D',
          '    properties:',
          '      label: Title',
          '      labelFontSize: 600', // inspector range 8..512
        ].join('\n') + '\n'
      ),
    });
    expect(find(report, 'E_PROPERTY_RANGE')).toMatchObject([{ nodeId: 'cam' }]);
    expect(find(report, 'W_PROPERTY_RANGE')).toMatchObject([{ nodeId: 'title' }]);
  });

  it('E_PROPERTY_ENUM', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: r\n    type: ColorRect2D\n    properties:\n      layout:\n        enabled: true\n        horizontalAlign: Right\n'
      ),
    });
    expect(find(report, 'E_PROPERTY_ENUM')).toMatchObject([
      {
        path: 'root[0].properties.layout.horizontalAlign',
        fix: 'write layout.horizontalAlign: right',
      },
    ]);
  });

  it('E_EMOJI_AS_ART: only emoji-only text; an emoji in a sentence is fine', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: coin\n    type: Button2D\n    properties:\n      label: "🪙"\n  - id: score\n    type: Label2D\n    properties:\n      label: "Score: 10 🪙"\n'
      ),
    });
    expect(find(report, 'E_EMOJI_AS_ART')).toMatchObject([{ nodeId: 'coin' }]);
  });

  it('E_GEOMETRY_PARAMS: a procedural shape or modifier that cannot build; a good one passes', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: roof\n    type: GeometryMesh\n    properties:\n      geometry: extrude\n      shape: { points: [[0, 0], [1, 0]] }\n' +
          '  - id: post\n    type: GeometryMesh\n    properties:\n      geometry: box\n      modifiers: [{ type: wobble }]\n' +
          '  - id: vase\n    type: GeometryMesh\n    properties:\n      geometry: lathe\n      shape: { points: [[0, 0], [0.3, 0.5], [0, 1]] }\n      modifiers: [{ type: twist, angle: 30 }]\n      shading: flat\n'
      ),
    });
    expect(find(report, 'E_GEOMETRY_PARAMS')).toMatchObject([
      { nodeId: 'roof' },
      { nodeId: 'post' },
    ]);
    expect(report.diagnostics.filter(d => d.nodeId === 'vase')).toEqual([]);
  });
});

describe('level 1: components', () => {
  it('E_UNKNOWN_COMPONENT: typo in core:, missing namespace', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node3D\n    components:\n      - type: core:Rotat\n      - type: Rotate\n'
      ),
    });
    expect(find(report, 'E_UNKNOWN_COMPONENT').map(d => d.fix)).toEqual([
      'type: core:Rotate',
      'type: core:Rotate',
    ]);
  });

  it('E_UNKNOWN_CONFIG_KEY: core: config against the registry schema', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node3D\n    components:\n      - type: core:Rotate\n        config: { rotationSpeed: 2, bogus: 1 }\n'
      ),
    });
    expect(find(report, 'E_UNKNOWN_CONFIG_KEY')).toMatchObject([
      { path: 'root[0].components[0].config.bogus' },
    ]);
  });

  it('core:Shake `direction` and core:PunchScale `axis` are known keys; a bad axis is not', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n' +
          '      - type: core:Shake\n        config: { amplitude: 6, direction: 1.57 }\n' +
          "      - type: core:PunchScale\n        config: { amount: -0.25, axis: 'y' }\n" +
          "      - type: core:PunchScale\n        config: { axis: 'z' }\n"
      ),
    });
    expect(find(report, 'E_UNKNOWN_CONFIG_KEY')).toEqual([]);
    expect(report.diagnostics.filter(d => d.path?.includes('components[1]'))).toEqual([]);
    expect(report.diagnostics.some(d => d.path === 'root[0].components[2].config.axis')).toBe(true);
  });

  it('E_USER_SCRIPT_NOT_FOUND: the id is the export name of an `extends Script` file', async () => {
    const report = await run(
      {
        'scripts/Spinner.ts': SCRIPT_SPINNER,
        'scenes/a.pix3scene': scene(
          '  - id: a\n    type: Node2D\n    components:\n      - type: user:Spinner\n      - type: user:Spiner\n'
        ),
      },
      { hydrate: false }
    );
    expect(find(report, 'E_USER_SCRIPT_NOT_FOUND')).toMatchObject([{ fix: 'type: user:Spinner' }]);
    expect(report.notes.join(' ')).toContain('(user: component properties not checked)');
  });

  it('E_AUTOLOAD: an autoload whose script or class does not resolve, a bad or repeated entry', async () => {
    const autoloads = [
      '  - singleton: Spin',
      '    scriptPath: scripts/Spinner.ts', // fine: exports Spinner
      '  - singleton: Gone',
      '    scriptPath: scripts/Gone.ts', // [1] no such file
      '  - singleton: Outside',
      '    scriptPath: src/game/State.ts', // [2] not a script dir
      '  - singleton: Named',
      '    scriptPath: scripts/Helpers.ts', // [3] exports Spinner2, not Helpers
      '  - singleton: Spin',
      '    scriptPath: scripts/Spinner.ts', // [4] repeated singleton
      '  - scriptPath: scripts/Spinner.ts', // [5] no singleton
      '  - singleton: Off',
      '    scriptPath: scripts/Off.ts', // [6] disabled: never built, not checked
      '    enabled: false',
    ].join('\n');
    const report = await run(
      {
        'pix3project.yaml': `${MANIFEST}autoloads:\n${autoloads}\n`,
        'scripts/Spinner.ts': SCRIPT_SPINNER,
        'scripts/Helpers.ts': SCRIPT_SPINNER.replace(/Spinner/g, 'Spinner2'),
        'src/game/State.ts': SCRIPT_SPINNER.replace(/Spinner/g, 'State'),
      },
      { hydrate: false }
    );
    const found = find(report, 'E_AUTOLOAD');
    expect(found.map(d => d.path)).toEqual([
      'autoloads[1].scriptPath',
      'autoloads[2].scriptPath',
      'autoloads[3].scriptPath',
      'autoloads[4].singleton',
      'autoloads[5]',
    ]);
    expect(found.every(d => d.file === 'pix3project.yaml' && d.severity === 'error')).toBe(true);
    expect(found[0]).toMatchObject({
      line: 10,
      message: expect.stringContaining('does not exist'),
    });
    expect(found[2].message).toContain('does not export Helpers');

    const clean = await run(
      {
        'pix3project.yaml': `${MANIFEST}autoloads:\n  - singleton: Spin\n    scriptPath: res://scripts/Spinner.ts\n`,
        'scripts/Spinner.ts': SCRIPT_SPINNER,
      },
      { hydrate: false }
    );
    expect(codesOf(clean)).not.toContain('E_AUTOLOAD');
  });

  it('E_AUTOLOAD: a .js script is not an entry (the roots glob .ts only), whatever its text says', async () => {
    const report = await run(
      {
        'pix3project.yaml': `${MANIFEST}autoloads:\n  - singleton: Spin\n    scriptPath: scripts/Spinner.js\n`,
        'scripts/Spinner.js': SCRIPT_SPINNER,
      },
      { hydrate: false }
    );
    expect(find(report, 'E_AUTOLOAD')).toMatchObject([
      { path: 'autoloads[0].scriptPath', message: expect.stringContaining('not .js') },
    ]);
  });

  it('a class extending an intermediate base registers: no textual gate on "extends Script"', async () => {
    // The editor's glob root evaluates every scripts/*.ts; a file without the words `extends
    // Script` used to be dropped by level 1 (E_USER_SCRIPT_NOT_FOUND) and level 2 (not compiled)
    // while the editor ran it.
    const report = await run(
      {
        'scripts/BaseScript.ts': SCRIPT_SPINNER.replace(/Spinner/g, 'BaseScript'),
        'scripts/Jumper.ts':
          "import { BaseScript } from './BaseScript';\n\nexport class Jumper extends BaseScript {}\n",
        'scenes/a.pix3scene': scene(
          '  - id: a\n    type: Node2D\n    components:\n      - type: user:Jumper\n        config: { speed: 2 }\n'
        ),
      },
      { hydrate: false }
    );
    expect(codesOf(report)).not.toContain('E_USER_SCRIPT_NOT_FOUND');
    expect(codesOf(report)).not.toContain('E_UNKNOWN_COMPONENT');
    const compiled = await run({
      'scripts/BaseScript.ts': SCRIPT_SPINNER.replace(/Spinner/g, 'BaseScript'),
      'scripts/Jumper.ts':
        "import { BaseScript } from './BaseScript';\n\nexport class Jumper extends BaseScript {}\n",
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Jumper\n        config: { speed: 2, bogus: 1 }\n'
      ),
    });
    // Level 2 compiled it and knows its schema: the bogus key is reported, the component exists.
    expect(codesOf(compiled)).not.toContain('E_USER_SCRIPT_NOT_FOUND');
    expect(find(compiled, 'E_UNKNOWN_CONFIG_KEY')).toMatchObject([
      { path: 'root[0].components[0].config.bogus' },
    ]);
  });

  it('E_AUTOLOAD at level 2: the file exports a name like the file that is not a Script class', async () => {
    const report = await run({
      'pix3project.yaml': `${MANIFEST}autoloads:\n  - singleton: Fake\n    scriptPath: scripts/Fake.ts\n  - singleton: Spin\n    scriptPath: scripts/Spinner.ts\n`,
      'scripts/Fake.ts':
        '// mentions extends Script only in this comment\nconst gate = "extends Script";\nexport class Fake {\n  static getPropertySchema() { return { nodeType: "Fake", properties: [] }; }\n}\nexport { gate };\n',
      'scripts/Spinner.ts': SCRIPT_SPINNER,
    });
    expect(find(report, 'E_AUTOLOAD')).toMatchObject([
      {
        path: 'autoloads[0].scriptPath',
        message: expect.stringContaining('registers no Script class Fake'),
      },
    ]);
  });

  it('scans export names the way the editor registers them', () => {
    const { names, hasStar } = scanExportNames(
      [
        'export class A extends Script {}',
        '// export class Commented extends Script {}',
        'class B extends Script {}',
        'export { B as Renamed, type T }',
        'export default class extends Script {}',
        'export * from "./base";',
      ].join('\n')
    );
    expect(names.sort()).toEqual(['A', 'Renamed', 'default']);
    expect(hasStar).toBe(true);
  });
});

describe('level 1: references and prefabs', () => {
  it('E_MISSING_RESOURCE: res:// anywhere, bare resource paths, case mismatch', async () => {
    const report = await run({
      'sprites/Coin.png': PNG,
      'scenes/a.pix3scene': scene(
        [
          '  - id: s',
          '    type: Sprite2D',
          '    properties:',
          '      texture: { type: texture, url: res://sprites/nope.png }',
          '  - id: t',
          '    type: Sprite2D',
          '    properties:',
          '      texture: res://sprites/coin.png',
          '    components:',
          '      - type: core:PlaySound',
          '        config: { audioTrack: res://audio/missing.ogg }',
          // The directory a script builds its paths in; no sound, and no picture for a sprite.
          '      - type: core:PlaySound',
          '        config: { audioTrack: res://sprites/cards }',
          '      - type: user:Cards',
          '        config: { folder: res://sprites/cards/, typo: res://sprites/card, levels: res://levels }',
          // Or the start of the names there; not with the extension forgotten, nor in the root.
          '      - type: user:Cards',
          '        config: { prefix: res://sprites/cards/c-, bare: res://sprites/cards/a, root: res://c- }',
          // Of directories as well; what ends in a slash is one, not the start of `coin-gold.png`.
          '      - type: user:Cards',
          '        config: { men: res://men/man-, levels: res://men/level, moved: res://men/coin/ }',
          // A directory of notes is no start of `world1/`, and `build/` never ships.
          '      - type: user:Cards',
          '        config: { notes: res://men/world, output: res://men/build/ }',
          '  - id: u',
          '    type: Sprite2D',
          '    properties:',
          '      texture: res://sprites/cards',
        ].join('\n') + '\n'
      ),
      'sprites/cards/a.png': PNG,
      'sprites/cards/a-big.png': PNG,
      'sprites/cards/c-1.png': PNG,
      'men/man-red/body.png': PNG,
      'men/level1/back.png': PNG,
      'men/coin-gold.png': PNG,
      'men/world/SOURCES.md': 'to be drawn',
      'men/world1/back.png': PNG,
      'men/build/house.png': PNG,
      'c-1.png': PNG,
      'levels/1.txt': '#..#',
    });
    const missing = find(report, 'E_MISSING_RESOURCE');
    expect(missing.map(d => d.path)).toEqual([
      'root[0].properties.texture.url',
      'root[1].properties.texture',
      'root[1].components[0].config.audioTrack',
      'root[1].components[1].config.audioTrack',
      'root[1].components[2].config.levels',
      'root[1].components[2].config.typo',
      'root[1].components[3].config.bare',
      'root[1].components[3].config.root',
      'root[1].components[4].config.moved',
      'root[1].components[5].config.notes',
      'root[1].components[5].config.output',
      'root[2].properties.texture',
    ]);
    expect(missing[1].fix).toBe('the file is res://sprites/Coin.png (case differs)');
    expect(missing[3].message).toContain('is a directory, not a file');
    expect(missing[4].message).toContain('the build takes them for notes');
    expect(missing[9].message).toContain('the build takes them for notes');
    expect(missing[10].message).toContain('a directory the build never ships');
  });

  it('E_MISSING_PREFAB', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene('  - id: i\n    instance: res://scenes/nope.pix3scene\n'),
    });
    expect(find(report, 'E_MISSING_PREFAB')).toMatchObject([{ nodeId: 'i' }]);
  });

  it('E_PREFAB_CYCLE', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene('  - id: x\n    instance: res://scenes/b.pix3scene\n'),
      'scenes/b.pix3scene': scene('  - id: y\n    instance: res://scenes/a.pix3scene\n'),
    });
    const cycles = find(report, 'E_PREFAB_CYCLE');
    expect(cycles.map(d => d.file)).toEqual(['scenes/a.pix3scene', 'scenes/b.pix3scene']);
    expect(cycles[0].message).toContain(
      'scenes/a.pix3scene -> scenes/b.pix3scene -> scenes/a.pix3scene'
    );
  });

  it('E_PREFAB_ROOT: an instanced prefab needs exactly one root', async () => {
    const report = await run({
      'scenes/two.pix3scene': scene('  - id: p\n    type: Node2D\n  - id: q\n    type: Node2D\n'),
      'scenes/a.pix3scene': scene('  - id: i\n    instance: res://scenes/two.pix3scene\n'),
    });
    expect(find(report, 'E_PREFAB_ROOT')).toMatchObject([{ file: 'scenes/a.pix3scene' }]);
  });

  it('E_UNKNOWN_OVERRIDE_TARGET, and instance/override property keys against the prefab schema', async () => {
    const report = await run({
      'scenes/prefab.pix3scene': scene(
        '  - id: root\n    type: Group2D\n    children:\n      - id: label\n        type: Label2D\n        properties: { label: A }\n'
      ),
      'scenes/a.pix3scene': scene(
        [
          '  - id: i',
          '    instance: res://scenes/prefab.pix3scene',
          '    properties:',
          '      transform: { position: [5, 5] }',
          '      bogus: 1',
          '    overrides:',
          '      byLocalId:',
          '        label:',
          '          properties: { label: B, labelColr: "#fff" }',
          '        nope:',
          '          properties: { label: C }',
        ].join('\n') + '\n'
      ),
    });
    expect(find(report, 'E_UNKNOWN_OVERRIDE_TARGET')).toMatchObject([
      { path: 'root[0].overrides.byLocalId.nope' },
    ]);
    expect(find(report, 'E_UNKNOWN_PROPERTY').map(d => d.path)).toEqual([
      'root[0].properties.bogus',
      'root[0].overrides.byLocalId.label.properties.labelColr',
    ]);
  });

  it('W_MANIFEST_EXPORT: the 1.x export: block, which no 2.x build reads', async () => {
    const root = makeProject({});
    writeFileSync(
      join(root, 'pix3project.yaml'),
      `${MANIFEST}export:\n  pruneUnusedAssets: true\n  includeGlobs: [audio/**]\n`
    );
    const report = await validateProject({ projectRoot: root });
    const found = find(report, 'W_MANIFEST_EXPORT');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'pix3project.yaml', path: 'export', line: 6 });
    expect(found[0].fix).toContain('vite.config.ts');
    expect(codesOf(await run({}))).not.toContain('W_MANIFEST_EXPORT');
  });

  it('W_STORAGE_NAMESPACE: a script saves and the manifest names no valid namespace', async () => {
    const saves = {
      'scripts/Save.ts': 'export const best = (s: any) => s.storage.get("best", 0);\n',
    };
    const found = find(await run(saves), 'W_STORAGE_NAMESPACE');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'pix3project.yaml', path: 'storage' });
    expect(found[0].fix).toMatch(/^storage:\n {2}namespace: [a-z0-9-]+-[0-9a-f]{4}$/);
    // No script saves: nothing to share, nothing to say.
    expect(codesOf(await run({}))).not.toContain('W_STORAGE_NAMESPACE');
    const root = makeProject(saves);
    writeFileSync(join(root, 'pix3project.yaml'), `${MANIFEST}storage:\n  namespace: "a:b"\n`);
    expect(find(await validateProject({ projectRoot: root }), 'W_STORAGE_NAMESPACE')).toMatchObject(
      [{ path: 'storage.namespace' }]
    );
    writeFileSync(join(root, 'pix3project.yaml'), `${MANIFEST}storage:\n  namespace: cats-x7k2\n`);
    expect(codesOf(await validateProject({ projectRoot: root }))).not.toContain(
      'W_STORAGE_NAMESPACE'
    );
  });

  it('W_UNUSED_ASSET: whole-project runs only', async () => {
    const files = {
      'sprites/used.png': PNG,
      'sprites/by-script.png': PNG,
      'sprites/unused.png': PNG,
      'scripts/Loader.ts': "export const path = 'res://sprites/by-script.png';\n",
      'scenes/a.pix3scene': scene(
        '  - id: s\n    type: Sprite2D\n    properties:\n      texture: res://sprites/used.png\n'
      ),
    };
    const report = await run(files);
    expect(find(report, 'W_UNUSED_ASSET').map(d => d.file)).toEqual(['sprites/unused.png']);
    const subset = await run(files, { files: ['scenes/a.pix3scene'] });
    expect(codesOf(subset)).not.toContain('W_UNUSED_ASSET');
  });

  it('W_SCRIPT_MISSING_RESOURCE: a res:// literal in a script that names no file', async () => {
    const report = await run({
      'sprites/gem-red.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>',
      'sprites/gem-blue.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>',
      'scripts/Board.ts': [
        "export const ok = 'res://sprites/gem-red.svg';",
        "export const list = 'res://sprites/gem-red.svg,res://sprites/gem-blue.svg';",
        "export const typo = 'res://sprites/gem-gren.svg';",
        'export const dyn = (k: string) => `res://sprites/gem-${k}.svg`;',
        '',
      ].join('\n'),
    });
    expect(find(report, 'W_SCRIPT_MISSING_RESOURCE').map(d => [d.file, d.line])).toEqual([
      ['scripts/Board.ts', 3],
    ]);
  });

  it.each([
    '`res://sprites/gems/gem-${kind}.png`',
    "'res://sprites/gems/gem-' + kind + '.png'",
    '"res://sprites/gems/" + kind + ".png"',
    "'res://sprites/gems/gem.v2' + kind + '.png'",
    "['res://sprites/gems', kind].join('/')",
  ])('W_UNUSED_ASSET: %s uses its whole directory (as the build ships it)', async path => {
    const report = await run({
      'sprites/gems/gem-red.png': PNG,
      'sprites/gems/gem-blue.png': PNG,
      'sprites/other.png': PNG,
      'sprites/SOURCES.md': '# Sources\nhand-made\n',
      'sprites/LICENSE-CC-BY-4.0': 'by\n',
      'sprites/gems/LICENSE.txt': 'CC0\n',
      'scripts/Board.ts': [
        `export const gem = (kind: string) => ${path};`,
        "export const typo = 'res://sprites/gone.png';",
        "export const dotted = 'res://sprites/v1.2';",
      ].join('\n'),
      'sprites/v1.2/a.png': PNG,
    });
    expect(find(report, 'W_UNUSED_ASSET').map(d => d.file)).toEqual(['sprites/other.png']);
    expect(find(report, 'W_SCRIPT_MISSING_RESOURCE').map(d => d.line)).toEqual([2]);
  });

  it('W_UNUSED_ASSET: a data file uses a directory too; a comment, a test, a prefix check do not', async () => {
    const report = await run({
      'sprites/cards/a.png': PNG,
      'sprites/tiles/tile-1.png': PNG,
      'sprites/old/a.png': PNG,
      'sprites/tested/a.png': PNG,
      'data/sets.yaml': 'folder: res://sprites/cards/\nprefix: res://sprites/tiles/tile-\n',
      'scripts/Board.ts': [
        '// The pictures of `res://sprites/old/` are gone.',
        "export const wasOld = (path: string) => path.startsWith('res://sprites/old/');",
      ].join('\n'),
      'scripts/Board.spec.ts':
        "export const picture = (n: string) => 'res://sprites/tested/' + n;\n",
    });
    expect(find(report, 'W_UNUSED_ASSET').map(d => d.file)).toEqual([
      'sprites/old/a.png',
      'sprites/tested/a.png',
    ]);
  });
});

describe('level 2: hydration with compiled user scripts', () => {
  it('E_LOAD: the loader rejects what level 1 lets through', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene('  - id: m\n    type: InstancedMesh3D\n'),
    });
    expect(find(report, 'E_LOAD')[0]?.message).toMatch(/maxInstances/);
    expect(report.level2).toMatchObject({ state: 'ran', filesHydrated: 1 });
  });

  it('E_UNKNOWN_CONFIG_KEY / E_PROPERTY_TYPE on user: config once the script is compiled', async () => {
    const report = await run({
      'scripts/Spinner.ts': SCRIPT_SPINNER,
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Spinner\n        config: { speed: fast, spped: 2 }\n'
      ),
    });
    expect(find(report, 'E_UNKNOWN_CONFIG_KEY')).toMatchObject([
      { path: 'root[0].components[0].config.spped', fix: 'did you mean speed?' },
    ]);
    expect(find(report, 'E_PROPERTY_TYPE')).toMatchObject([
      { path: 'root[0].components[0].config.speed' },
    ]);
    // The same project with --no-hydrate checks neither, and says so.
    const level1 = await run(
      {
        'scripts/Spinner.ts': SCRIPT_SPINNER,
        'scenes/a.pix3scene': scene(
          '  - id: a\n    type: Node2D\n    components:\n      - type: user:Spinner\n        config: { spped: 2 }\n'
        ),
      },
      { hydrate: false }
    );
    expect(level1.errorCount).toBe(0);
    expect(level1.level2).toEqual({ state: 'disabled' });
  });

  it('E_PENDING_COMPONENT: the export exists in text but is not a Script class', async () => {
    const report = await run({
      'scripts/Fake.ts':
        '// mentions extends Script only in this comment\nconst gate = "extends Script";\nexport class Fake {\n  static getPropertySchema() { return { nodeType: "Fake", properties: [] }; }\n}\nexport { gate };\n',
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Fake\n'
      ),
    });
    expect(codesOf(report)).not.toContain('E_USER_SCRIPT_NOT_FOUND');
    expect(find(report, 'E_PENDING_COMPONENT')).toMatchObject([{ nodeId: 'a' }]);
  });

  it('E_SCRIPT_COMPILE: a syntax error in the scripts', async () => {
    const report = await run({
      'scripts/Broken.ts':
        "import { Script } from '@pix3/runtime';\nexport class Broken extends Script { oops( }\n",
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Broken\n'
      ),
    });
    expect(find(report, 'E_SCRIPT_COMPILE')[0]).toMatchObject({
      file: 'scripts/Broken.ts',
      line: 2,
    });
    expect(report.notes.join(' ')).toContain('(user: component properties not checked)');
    // The scene was not checked, and the report says so in so many words instead of "0 hydrated".
    expect(report.level2).toMatchObject({
      state: 'ran',
      filesHydrated: 0,
      filesSkippedForScripts: 1,
    });
    expect(report.notes.some(note => /^SKIPPED: 1 scene\(s\) .*E_SCRIPT_COMPILE/.test(note))).toBe(
      true
    );
  });

  it('compiles what Vite and pix3 smoke compile: a .wasm import, import.meta.env.MODE', async () => {
    // Level 2 had no .wasm loader (E_SCRIPT_COMPILE for a script the editor and smoke run).
    const report = await run({
      'scripts/codec.wasm': '\0asm',
      'scripts/Decoder.ts':
        "import { Script } from '@pix3/runtime';\nimport wasm from './codec.wasm';\nexport class Decoder extends Script { bytes = wasm.length; mode = import.meta.env.MODE; }\n",
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Decoder\n'
      ),
    });
    expect(codesOf(report)).not.toContain('E_SCRIPT_COMPILE');
    expect(report.level2).toMatchObject({ state: 'ran', filesHydrated: 1 });
  });

  it("hydrates a script that loads a picture with three's own loader, in a field or a setting", async () => {
    const report = await run({
      'scripts/Sky.ts': `import { Script } from '@pix3/runtime';
import { TextureLoader } from 'three';

export class Sky extends Script {
  stars = new TextureLoader().load('./stars.png');
  clouds = '';
  static getPropertySchema() {
    return {
      nodeType: 'Sky',
      properties: [
        {
          name: 'clouds',
          type: 'string' as const,
          getValue: (c: unknown) => (c as Sky).clouds,
          setValue: (c: unknown, v: unknown) => {
            (c as Sky).clouds = String(v);
            new TextureLoader().load(String(v));
          },
        },
      ],
    };
  }
}
`,
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Sky\n        config: { clouds: ./clouds.png }\n'
      ),
    });
    expect([report.errorCount, codesOf(report)]).toEqual([0, []]);
    expect(report.level2).toMatchObject({ state: 'ran', filesHydrated: 1 });
  });

  it('W_SCRIPT_IMPORT: scripts that throw at import (browser globals at top level)', async () => {
    const report = await run({
      'scripts/Throws.ts':
        "import { Script } from '@pix3/runtime';\nconst width = (globalThis as unknown as { window: { innerWidth: number } }).window.innerWidth;\nexport class Throws extends Script { w = width; }\n",
      'scenes/a.pix3scene': scene(
        '  - id: a\n    type: Node2D\n    components:\n      - type: user:Throws\n'
      ),
    });
    expect(find(report, 'W_SCRIPT_IMPORT')).toHaveLength(1);
    expect(report.errorCount).toBe(0);
  });

  it('W_HYDRATE_SKIPPED: no esbuild → level 2 skips scenes with user: components, says so', async () => {
    const report = await run(
      {
        'scripts/Spinner.ts': SCRIPT_SPINNER,
        'scenes/user.pix3scene': scene(
          '  - id: a\n    type: Node2D\n    components:\n      - type: user:Spinner\n'
        ),
        'scenes/core.pix3scene': scene('  - id: m\n    type: InstancedMesh3D\n'),
      },
      { esbuildSpecifier: 'pix3-esbuild-that-does-not-exist' }
    );
    expect(find(report, 'W_HYDRATE_SKIPPED')).toHaveLength(1);
    // Scenes without user: components are still hydrated.
    expect(find(report, 'E_LOAD').map(d => d.file)).toEqual(['scenes/core.pix3scene']);
    expect(report.level2).toMatchObject({ state: 'ran', filesHydrated: 1, filesSkipped: 1 });
  });

  it('W_RENDERABILITY_*: lit 3D content with no light and no camera', async () => {
    const report = await run({
      'scenes/a.pix3scene': scene('  - id: box\n    type: GeometryMesh\n'),
      // Instanced prefabs are not whole scenes: no renderability lint for them.
      'scenes/prefab.pix3scene': scene('  - id: box2\n    type: GeometryMesh\n'),
      'scenes/b.pix3scene': scene('  - id: i\n    instance: res://scenes/prefab.pix3scene\n'),
      // Spawned from a script only (instanced by no scene): its prefab folder says what it is.
      'scenes/prefabs/spawned.pix3scene': scene('  - id: box3\n    type: GeometryMesh\n'),
      'scenes/ui/overlay.pix3scene': scene('  - id: box4\n    type: GeometryMesh\n'),
    });
    const codes = report.diagnostics.filter(d => d.code.startsWith('W_RENDERABILITY_'));
    covered.add('W_RENDERABILITY');
    expect(codes.filter(d => d.file === 'scenes/a.pix3scene').map(d => d.code)).toEqual(
      expect.arrayContaining(['W_RENDERABILITY_NO_CAMERA_3D'])
    );
    expect(codes.filter(d => d.file === 'scenes/prefab.pix3scene')).toEqual([]);
    expect(codes.filter(d => d.file === 'scenes/prefabs/spawned.pix3scene')).toEqual([]);
    expect(codes.filter(d => d.file === 'scenes/ui/overlay.pix3scene')).toEqual([]);
  });

  it('W_RENDERABILITY_LIT_MATERIAL_NO_LIGHT: not for a MeshInstance whose model is all unlit', async () => {
    const gltf = (unlit: boolean) =>
      JSON.stringify({
        asset: { version: '2.0' },
        meshes: [{ primitives: [{ attributes: {}, material: 0 }] }],
        materials: [unlit ? { extensions: { KHR_materials_unlit: {} } } : {}],
      });
    const ship = (src: string) =>
      scene(
        `  - id: cam\n    type: Camera3D\n  - id: ship\n    type: MeshInstance\n    properties:\n      src: ${src}\n`
      );
    const report = await run({
      'models/unlit.gltf': gltf(true),
      'models/lit.gltf': gltf(false),
      'scenes/unlit.pix3scene': ship('res://models/unlit.gltf'),
      'scenes/lit.pix3scene': ship('res://models/lit.gltf'),
    });
    expect(find(report, 'W_RENDERABILITY_LIT_MATERIAL_NO_LIGHT').map(d => d.file)).toEqual([
      'scenes/lit.pix3scene',
    ]);
  });
});

describe('.prefab files', () => {
  it('a whole-project run validates every .prefab like a scene, but as a prefab', async () => {
    const files = {
      'scenes/a.pix3scene': scene(
        '  - id: i\n    instance: res://things/enemy.prefab\n  - id: cam\n    type: Camera2D\n'
      ),
      // Instanced by the scene; its sprite is used through it.
      'things/enemy.prefab': scene(
        '  - id: e\n    type: Sprite2D\n    properties:\n      texture: res://sprites/enemy.png\n'
      ),
      // Spawned from a script, instanced by no scene: still checked, still not a whole scene.
      'things/spawned.prefab': scene(
        '  - id: s\n    type: Sprit2D\n  - id: box\n    type: GeometryMesh\n'
      ),
      'sprites/enemy.png': PNG,
    };
    const report = await run(files);
    expect(report.files.map(f => f.file)).toEqual(
      expect.arrayContaining(['things/enemy.prefab', 'things/spawned.prefab'])
    );
    expect(find(report, 'E_UNKNOWN_NODE_TYPE').map(d => d.file)).toEqual(['things/spawned.prefab']);
    expect(find(report, 'W_UNUSED_ASSET')).toEqual([]);
    expect(
      report.diagnostics.filter(
        d => d.code.startsWith('W_RENDERABILITY_') && d.file.endsWith('.prefab')
      )
    ).toEqual([]);
  });

  it('pix3 validate names a .prefab file or finds it in a folder', async () => {
    const root = makeProject({ 'things/enemy.prefab': scene('  - id: e\n    type: Sprit2D\n') });
    const quiet = { cwd: root, stdout: () => {}, stderr: () => {} };
    expect(await runValidate(['things/enemy.prefab'], quiet)).toBe(1);
    expect(await runValidate(['things'], quiet)).toBe(1);
  });
});

describe('pix3 validate command', () => {
  const capture = () => {
    let stdout = '';
    let stderr = '';
    return {
      io: (cwd: string) => ({
        cwd,
        stdout: (text: string) => void (stdout += text),
        stderr: (text: string) => void (stderr += text),
      }),
      get stdout() {
        return stdout;
      },
      get stderr() {
        return stderr;
      },
    };
  };

  it('--json: diagnostics plus the sha256 of each validated file; exit 1 on error', async () => {
    const root = makeProject({
      'scenes/a.pix3scene': scene('  - id: a\n    type: Sprit2D\n'),
      'scenes/b.pix3scene': scene('  - id: b\n    type: Node2D\n'),
    });
    const out = capture();
    const code = await runValidate(['--json', 'scenes/a.pix3scene'], out.io(root));
    expect(code).toBe(1);
    const report = JSON.parse(out.stdout) as {
      ok: boolean;
      files: Array<{ file: string; sha256: string }>;
      diagnostics: Diagnostic[];
    };
    expect(report.ok).toBe(false);
    expect(report.files).toEqual([
      { file: 'scenes/a.pix3scene', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(report.diagnostics[0]).toMatchObject({
      severity: 'error',
      code: 'E_UNKNOWN_NODE_TYPE',
      file: 'scenes/a.pix3scene',
      nodeId: 'a',
      path: 'root[0].type',
      line: 4,
      fix: 'type: Sprite2D',
    });
  });

  it('human output, exit 0 with only warnings; finds the project from a subfolder', async () => {
    const root = makeProject({ 'scenes/a.pix3scene': scene('  - id: a\n    type: sprite2d\n') });
    const out = capture();
    expect(await runValidate([], out.io(join(root, 'scenes')))).toBe(0);
    expect(out.stdout).toContain('scenes/a.pix3scene:4  warning  W_TYPE_CASE [a]');
    expect(out.stdout).toMatch(/1 file\(s\) checked, 0 error\(s\), 1 warning\(s\)/);
  });

  it('exit 2 outside a project or on a bad argument', async () => {
    const out = capture();
    expect(await runValidate([], out.io(scratch))).toBe(2);
    expect(out.stderr).toContain('no pix3project.yaml');
    const root = makeProject({});
    expect(await runValidate(['--bogus'], capture().io(root))).toBe(2);
    expect(await runValidate(['pix3project.yaml'], capture().io(root))).toBe(2);
  });
});

describe('level 1: SVG sprites', () => {
  const X = 'xmlns="http://www.w3.org/2000/svg"';
  const RECT = '<rect width="64" height="32" fill="#fc3"/>';
  const sprite = (id: string, file: string): string =>
    [
      `  - id: ${id}`,
      '    type: Sprite2D',
      '    properties:',
      `      texture: { type: texture, url: res://sprites/${file} }`,
    ].join('\n') + '\n';
  const svgRun = (svgs: Record<string, string>): Promise<ValidateReport> =>
    run(
      {
        ...Object.fromEntries(
          Object.entries(svgs).map(([name, text]) => [`sprites/${name}`, text])
        ),
        'scenes/a.pix3scene': scene(
          Object.keys(svgs)
            .map((name, index) => sprite(`s${index}`, name))
            .join('')
        ),
      },
      { hydrate: false }
    );
  const svgCodes = (report: ValidateReport): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const d of report.diagnostics) {
      if (!d.code.includes('_SVG_')) continue;
      const file = /res:\/\/sprites\/(\S+?):/.exec(d.message)?.[1] ?? '?';
      (out[file] ??= []).push(d.code);
    }
    return out;
  };

  it('a sized SVG (width + height, or one of them + viewBox) passes', async () => {
    const report = await svgRun({
      'ok.svg': `<?xml version="1.0" encoding="UTF-8"?>\n<!-- art -->\n<svg ${X} width="64" height="32" viewBox="0 0 64 32">${RECT}</svg>`,
      'px.svg': `<svg ${X} width="64px" height="32px">${RECT}</svg>`,
      'derived.svg': `<svg ${X} width="64" viewBox="0 0 64 32">${RECT}</svg>`,
      'local-refs.svg': `<svg ${X} width="8" height="8"><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/><image href="data:image/png;base64,AAAA"/></svg>`,
    });
    expect(svgCodes(report)).toEqual({});
  });

  it('E_SVG_NO_SIZE: no width/height and no viewBox, or one dimension without a viewBox', async () => {
    const report = await svgRun({
      'bare.svg': `<svg ${X}>${RECT}</svg>`,
      'half.svg': `<svg ${X} width="64">${RECT}</svg>`,
    });
    const found = find(report, 'E_SVG_NO_SIZE');
    expect(found.map(d => d.path)).toEqual([
      'root[0].properties.texture.url',
      'root[1].properties.texture.url',
    ]);
    expect(found[0]).toMatchObject({ nodeId: 's0', line: 6 });
    expect(found[1].message).toContain('defaults to 150px');
  });

  it('W_SVG_VIEWBOX_ONLY: a viewBox without width/height (% counts as none)', async () => {
    const report = await svgRun({
      'vb.svg': `<svg ${X} viewBox="0 0 64 32">${RECT}</svg>`,
      'pct.svg': `<svg ${X} width="100%" height="100%" viewBox="0 0 64 32">${RECT}</svg>`,
    });
    expect(find(report, 'W_SVG_VIEWBOX_ONLY').map(d => d.nodeId)).toEqual(['s0', 's1']);
    expect(find(report, 'W_SVG_VIEWBOX_ONLY')[0].fix).toContain('add width/height in px');
    expect(report.errorCount).toBe(0);
  });

  it('W_SVG_EXTERNAL_REF: <image href=http…>, <use href=file>, url() and @import', async () => {
    const report = await svgRun({
      'ext.svg': [
        `<svg ${X} xmlns:xlink="http://www.w3.org/1999/xlink" width="8" height="8">`,
        '<style>@import url("https://fonts.example/a.css"); .a { fill: url(pattern.png) }</style>',
        '<image href="https://example.com/a.png"/><use xlink:href="parts.svg#coin"/></svg>',
      ].join(''),
    });
    const [ext] = find(report, 'W_SVG_EXTERNAL_REF');
    expect(ext.message).toContain('href="https://example.com/a.png"');
    expect(ext.message).toContain('href="parts.svg#coin"');
    expect(ext.message).toContain(', …');
  });

  it('E_SVG_INVALID: no xmlns, or not an SVG at all; reported once per file per scene', async () => {
    const report = await svgRun({
      'noxmlns.svg': `<svg width="64" height="32">${RECT}</svg>`,
      'html.svg': '<html><body>not an svg</body></html>',
    });
    expect(svgCodes(report)).toEqual({
      'noxmlns.svg': ['E_SVG_INVALID'],
      'html.svg': ['E_SVG_INVALID'],
    });
    expect(find(report, 'E_SVG_INVALID')[0].message).toContain('no xmlns');

    const twice = await run(
      {
        'sprites/bare.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
        'scenes/a.pix3scene': scene(sprite('a', 'bare.svg') + sprite('b', 'bare.svg')),
      },
      { hydrate: false }
    );
    expect(twice.diagnostics.filter(d => d.code === 'E_SVG_NO_SIZE')).toHaveLength(1);
  });
});

describe('level 1: .pix3anim frames', () => {
  const X = 'xmlns="http://www.w3.org/2000/svg"';
  const flipbook = (anim = 'res://sprites/coin/coin.pix3anim'): string =>
    scene(
      [
        '  - id: coin-spin',
        '    type: AnimatedSprite2D',
        '    properties:',
        `      animationResourcePath: ${anim}`,
        '      currentClip: spin',
        '      isPlaying: true',
      ].join('\n') + '\n'
    );
  const anim = (frames: string[], sheet = ''): string =>
    `${JSON.stringify(
      {
        version: '1.0.0',
        texturePath: sheet,
        clips: [{ name: 'spin', frames: frames.map(texturePath => ({ texturePath })) }],
      },
      null,
      2
    )}\n`;

  it('frames that exist (PNG, sized SVG, a URL) pass', async () => {
    const report = await run(
      {
        'sprites/coin/spin_0001.png': PNG,
        'sprites/coin/spin_0002.svg': `<svg ${X} width="8" height="8"/>`,
        'sprites/coin/coin.pix3anim': anim([
          'res://sprites/coin/spin_0001.png',
          'sprites/coin/spin_0002.svg',
          'https://cdn.example/spin_0003.png',
        ]),
        'scenes/a.pix3scene': flipbook(),
      },
      { hydrate: false }
    );
    expect(codesOf(report)).toEqual([]);
  });

  it('E_MISSING_FRAME: a frame or the spritesheet that does not exist, with the case hint', async () => {
    const report = await run(
      {
        'sprites/coin/spin_0001.png': PNG,
        'sprites/coin/coin.pix3anim': anim(
          [
            'res://sprites/coin/spin_0001.png',
            'res://sprites/coin/Spin_0001.png',
            'res://sprites/coin/spin_0009.png',
          ],
          'res://sprites/coin/sheet.png'
        ),
        'scenes/a.pix3scene': flipbook(),
      },
      { hydrate: false }
    );
    const found = find(report, 'E_MISSING_FRAME');
    expect(found.map(d => [d.file, d.path])).toEqual([
      ['sprites/coin/coin.pix3anim', 'texturePath'],
      ['sprites/coin/coin.pix3anim', 'clips[0].frames[1].texturePath'],
      ['sprites/coin/coin.pix3anim', 'clips[0].frames[2].texturePath'],
    ]);
    expect(found[0].message).toContain('the spritesheet');
    expect(found[1]).toMatchObject({
      message: expect.stringContaining('clip "spin" frame 2'),
      fix: 'the file is res://sprites/coin/spin_0001.png (case differs)',
    });
    expect(found[2].line).toBeGreaterThan(1);
    expect(report.errorCount).toBe(3);
  });

  it('E_SVG_*: an .svg frame passes the sprite rules, once per file per .pix3anim', async () => {
    const report = await run(
      {
        'sprites/coin/a.svg': `<svg width="8" height="8"/>`,
        'sprites/coin/b.svg': `<svg ${X} viewBox="0 0 8 8"/>`,
        'sprites/coin/coin.pix3anim': anim([
          'res://sprites/coin/a.svg',
          'res://sprites/coin/b.svg',
          'res://sprites/coin/a.svg',
        ]),
        'scenes/a.pix3scene': flipbook(),
      },
      { hydrate: false }
    );
    expect(report.diagnostics.map(d => [d.code, d.file, d.path])).toEqual([
      ['E_SVG_INVALID', 'sprites/coin/coin.pix3anim', 'clips[0].frames[0].texturePath'],
      ['W_SVG_VIEWBOX_ONLY', 'sprites/coin/coin.pix3anim', 'clips[0].frames[1].texturePath'],
    ]);
  });

  it('E_ANIM_JSON: not JSON, not an object, clips not a list', async () => {
    const report = await run(
      {
        'sprites/a.pix3anim': '{ "clips": [ }',
        'sprites/b.pix3anim': '[]',
        'sprites/c.pix3anim': '{ "clips": { "spin": [] } }',
        'scenes/a.pix3scene': scene(
          ['a', 'b', 'c']
            .map(
              name =>
                `  - id: ${name}\n    type: AnimatedSprite2D\n    properties:\n      animationResourcePath: res://sprites/${name}.pix3anim\n`
            )
            .join('')
        ),
      },
      { hydrate: false }
    );
    expect(find(report, 'E_ANIM_JSON').map(d => [d.file, d.path])).toEqual([
      ['sprites/a.pix3anim', undefined],
      ['sprites/b.pix3anim', ''],
      ['sprites/c.pix3anim', 'clips'],
    ]);
  });

  it('a whole-project run checks every .pix3anim; a run on some scenes, the ones they name', async () => {
    const files = {
      'sprites/coin/coin.pix3anim': anim(['res://sprites/coin/gone.png']),
      'sprites/orphan/orphan.pix3anim': anim(['res://sprites/orphan/gone.png']),
      'scenes/a.pix3scene': flipbook(),
      'scenes/b.pix3scene': scene('  - id: n\n    type: Node2D\n'),
    };
    const whole = await run(files, { hydrate: false });
    expect(whole.diagnostics.filter(d => d.code === 'E_MISSING_FRAME').map(d => d.file)).toEqual([
      'sprites/coin/coin.pix3anim',
      'sprites/orphan/orphan.pix3anim',
    ]);
    const some = await run(files, { hydrate: false, files: ['scenes/a.pix3scene'] });
    expect(some.diagnostics.filter(d => d.code === 'E_MISSING_FRAME').map(d => d.file)).toEqual([
      'sprites/coin/coin.pix3anim',
    ]);
    const none = await run(files, { hydrate: false, files: ['scenes/b.pix3scene'] });
    expect(codesOf(none)).toEqual([]);
  });
});

describe('level 1: pixels of the PNGs the scenes use', () => {
  // Real Codex sheets cut down to a few KB (`../image/fixtures/`, see `slice.spec.ts`), cut by
  // `pix3 slice` the right way and the wrong way inside a project.
  const FIXTURES = join(import.meta.dirname, '..', 'image', 'fixtures');
  const quiet = { cwd: '', stdout: () => {}, stderr: () => {} };
  const pixelProject = (): string => {
    const root = makeProject({
      'scenes/a.pix3scene': scene(
        [
          '  - id: board',
          '    type: Sprite2D',
          '    properties:',
          '      texture: { type: texture, url: res://sprites/islands-sheet.png }',
          '  - id: island',
          '    type: Sprite2D',
          '    properties:',
          '      texture: { type: texture, url: res://sprites/islands/islands_01.png }',
        ].join('\n') + '\n'
      ),
    });
    mkdirSync(join(root, 'sprites'));
    copyFileSync(join(FIXTURES, 'islands-keyed.png'), join(root, 'sprites/islands-sheet.png'));
    const slice = (args: string[]): void => {
      expect(runSliceCli(args, { ...quiet, cwd: root })).toBe(0);
    };
    copyFileSync(join(FIXTURES, 'icons-ui.png'), join(root, 'icons.png'));
    // The sheet's rows are not on a 2×2 grid: the first icon reaches into the row below.
    slice(['icons.png', '--grid', '2x2', '--anim', 'cut']);
    // Three rows over two: a piece of an icon lands in the cell below.
    slice(['icons.png', '--grid', '2x3', '--anim', 'bleed']);
    slice(['icons.png', '--blobs', '--join', '2', '--anim', 'good']);
    slice([
      join(FIXTURES, 'islands-keyed.png'),
      '--blobs',
      '--join',
      '2',
      '--out',
      'sprites/islands',
      '--names',
      'islands_01,islands_02,islands_03',
    ]);
    return root;
  };

  it('W_SPRITE_NO_ALPHA, W_FRAME_CLIPPED, W_FRAME_BLEED fire on the mistakes and nowhere else', async () => {
    const report = await validateProject({ projectRoot: pixelProject(), hydrate: false });
    expect(find(report, 'W_SPRITE_NO_ALPHA').map(d => [d.file, d.message.split(':')[0]])).toEqual([
      ['sprites/islands-sheet.png', 'sprites/islands-sheet.png, used by scenes/a.pix3scene'],
    ]);
    expect(find(report, 'W_FRAME_CLIPPED').map(d => [d.file, d.path])).toEqual([
      ['sprites/cut/cut.pix3anim', 'clips[0].frames[0].texturePath'],
    ]);
    expect(find(report, 'W_FRAME_CLIPPED')[0].message).toMatch(
      /frame sprites\/cut\/cut_0001\.png: the art runs into the bottom edge \(\d+ px\) where 3 of 4 frames/
    );
    expect(find(report, 'W_FRAME_BLEED').map(d => [d.file, d.path, d.message])).toEqual([
      [
        'sprites/bleed/bleed.pix3anim',
        'clips[0].frames[4].texturePath',
        'frame sprites/bleed/bleed_0005.png: a piece of another picture (22×7 at 33,0) is cut by the top edge — the slice took part of a neighbour.',
      ],
    ]);
    expect(report.diagnostics.filter(d => d.file.startsWith('sprites/good/'))).toEqual([]);
  });

  it('caches what it measured by mtime and size; --no-pixels decodes nothing', async () => {
    const root = pixelProject();
    await validateProject({ projectRoot: root, hydrate: false });
    const cachePath = join(root, '.pix3/cache/pixels.json');
    const cache = JSON.parse(readFileSync(cachePath, 'utf8'));
    expect(Object.keys(cache.files)).toContain('sprites/islands-sheet.png');
    // A cached entry is believed while the file's mtime and size match: clear its backdrop and
    // the warning goes; touch the file and it is measured again.
    cache.files['sprites/islands-sheet.png'].facts.backdrop = null;
    writeFileSync(cachePath, JSON.stringify(cache));
    const cached = await validateProject({ projectRoot: root, hydrate: false });
    expect(codesOf(cached)).not.toContain('W_SPRITE_NO_ALPHA');
    const later = new Date(Date.now() + 5000);
    utimesSync(join(root, 'sprites/islands-sheet.png'), later, later);
    expect(codesOf(await validateProject({ projectRoot: root, hydrate: false }))).toContain(
      'W_SPRITE_NO_ALPHA'
    );
    const off = await validateProject({
      projectRoot: pixelProject(),
      hydrate: false,
      pixels: false,
    });
    expect(codesOf(off).filter(code => /^W_(SPRITE|FRAME)_/.test(code))).toEqual([]);
  });
});

describe('level 1: locale tables and labelKey', () => {
  const table = (strings: Record<string, unknown>, sprites: Record<string, unknown> = {}) =>
    `${JSON.stringify({ $meta: { locale: 'x' }, strings, sprites }, null, 2)}\n`;
  const labels = (...keys: string[]): string =>
    scene(
      keys
        .map(
          (key, index) =>
            `  - id: l${index}\n    type: Label2D\n    properties:\n      label: Text\n      labelKey: ${key}\n`
        )
        .join('')
    );
  const declared = (block: string): string => `${MANIFEST}localization:\n${block}`;

  it('declared and discovered tables that load, with every key, pass', async () => {
    const discovered = await run(
      {
        'locales/en.json': table({ 'menu.play': 'Play' }),
        'locales/de.json': table({ 'menu.play': 'Spielen' }),
        'scenes/a.pix3scene': labels('menu.play'),
      },
      { hydrate: false }
    );
    expect(codesOf(discovered)).toEqual([]);
    const withBlock = await run(
      {
        'pix3project.yaml': declared('  defaultLocale: en\n  locales: [en, de]\n'),
        'locales/en.json': table({ 'menu.play': 'Play' }),
        'locales/de.json': table({ 'menu.play': 'Spielen' }),
        'scenes/a.pix3scene': labels('menu.play'),
      },
      { hydrate: false }
    );
    expect(codesOf(withBlock)).toEqual([]);
  });

  it('W_LOCALE_KEY_MISSING / _PLURAL_OTHER / _UNTRANSLATED: another locale against the default', async () => {
    const report = await run(
      {
        'locales/en.json': table({
          'menu.play': 'Play',
          'menu.quit': 'Quit',
          'menu.title': 'Pixel Pass',
          'hud.level': 'LEVEL {n}',
          'hud.taxi': 'Taxi',
          'coins.one': '{count} coin',
          'coins.other': '{count} coins',
          'lives.one': '{count} life',
        }),
        'locales/de.json': `${JSON.stringify(
          {
            $meta: { locale: 'de', sameAsDefault: ['menu.title'] },
            strings: {
              'menu.play': 'Play the game',
              'menu.quit': '',
              'menu.title': 'Pixel Pass',
              'hud.level': 'LEVEL {n}',
              'hud.taxi': 'Taxi',
              'coins.one': '{count} Münze',
              'coins.other': '{count} Münzen',
              'lives.other': '{count} Leben',
            },
          },
          null,
          2
        )}\n`,
        'locales/ru.json': table({
          'menu.play': 'Играть',
          'menu.quit': 'Quit the game',
          'menu.title': 'Pixel Pass',
          'hud.level': 'УРОВЕНЬ {n}',
          'hud.taxi': 'Такси',
          'coins.one': '{count} монета',
          'coins.few': '{count} монеты',
          'lives.one': '{count} жизнь',
          'lives.few': '{count} жизни',
          'lives.many': '{count} жизней',
          'lives.other': '{count} жизни',
        }),
        'locales/ja.json': table({
          'menu.play': 'プレイ',
          'menu.quit': '終了',
          'menu.title': 'Pixel Pass',
          'hud.level': 'レベル {n}',
          'hud.taxi': 'タクシー',
          'coins.other': '{count} コイン',
          'lives.other': '{count} ライフ',
        }),
      },
      { hydrate: false }
    );
    const at = (code: string): string[] => find(report, code).map(d => `${d.file} ${d.path}`);
    expect(at('W_LOCALE_KEY_MISSING')).toEqual([
      'locales/de.json strings.lives.one',
      'locales/de.json strings.menu.quit',
      'locales/ru.json strings.coins.many',
    ]);
    expect(at('W_LOCALE_PLURAL_OTHER')).toEqual([
      'locales/en.json strings.lives.one',
      'locales/ru.json strings.coins.one',
    ]);
    // "Play the game" is English but not the default's text; one word ("Taxi") and a word with a
    // param ("LEVEL {n}") are too often the same in both languages.
    expect(at('W_LOCALE_UNTRANSLATED')).toEqual([
      'locales/ja.json strings.menu.title',
      'locales/ru.json strings.menu.quit',
      'locales/ru.json strings.menu.title',
    ]);
    expect(find(report, 'W_LOCALE_UNTRANSLATED')[0].fix).toContain('sameAsDefault');
    const badList = await run(
      {
        'locales/en.json': table({ a: 'A' }),
        'locales/de.json': '{ "$meta": { "sameAsDefault": "a" }, "strings": { "a": "A" } }',
      },
      { hydrate: false }
    );
    expect(find(badList, 'W_LOCALE_JSON').map(d => d.path)).toEqual(['$meta.sameAsDefault']);
  });

  it('E_LOCALE_MISSING for the default / fallback locale, W_LOCALE_MISSING for another, at its line', async () => {
    const report = await run(
      {
        'pix3project.yaml': declared(
          '  defaultLocale: en\n  fallbackLocale: fr\n  locales: [en, fr, de]\n'
        ),
        'locales/en.json': table({}),
      },
      { hydrate: false }
    );
    expect(find(report, 'E_LOCALE_MISSING')).toMatchObject([
      {
        file: 'pix3project.yaml',
        path: 'localization.fallbackLocale',
        line: 8,
        message: expect.stringContaining('the fallback locale "fr" has no table locales/fr.json'),
      },
    ]);
    expect(find(report, 'W_LOCALE_MISSING')).toMatchObject([
      { file: 'pix3project.yaml', path: 'localization.locales[2]', severity: 'warning' },
    ]);
    const noDefault = await run(
      { 'pix3project.yaml': declared('  locales: [en]\n') },
      { hydrate: false }
    );
    expect(noDefault.diagnostics.map(d => [d.code, d.path])).toEqual([
      ['E_LOCALE_MISSING', 'localization.defaultLocale'],
    ]);
  });

  it('E_LOCALE_JSON / W_LOCALE_JSON: not JSON, not an object, strings not a map', async () => {
    const report = await run(
      {
        'pix3project.yaml': declared('  defaultLocale: en\n  locales: [en, de, fr]\n'),
        'locales/en.json': '{ "strings": { "a": "A", } }',
        'locales/de.json': '"Hallo"',
        'locales/fr.json': '{ "strings": ["a"] }',
      },
      { hydrate: false }
    );
    expect(find(report, 'E_LOCALE_JSON').map(d => d.file)).toEqual(['locales/en.json']);
    expect(find(report, 'W_LOCALE_JSON').map(d => [d.file, d.path])).toEqual([
      ['locales/de.json', undefined],
      ['locales/fr.json', 'strings'],
    ]);
  });

  it('E_LOCALE_VALUE / W_LOCALE_VALUE: a value the runtime drops (nested keys, numbers)', async () => {
    const report = await run(
      {
        'locales/en.json': table({ menu: { play: 'Play' }, ok: 'OK' }),
        'locales/de.json': table({ ok: 'OK', count: 3 }, { logo: null }),
      },
      { hydrate: false }
    );
    expect(find(report, 'E_LOCALE_VALUE')).toMatchObject([
      {
        file: 'locales/en.json',
        path: 'strings.menu',
        fix: expect.stringContaining('"menu.play"'),
      },
    ]);
    expect(find(report, 'W_LOCALE_VALUE').map(d => d.path)).toEqual([
      'strings.count',
      'sprites.logo',
    ]);
  });

  it('E_LOCALE_KEY: a labelKey with no text in the default (nor the fallback) locale', async () => {
    const files = {
      'pix3project.yaml': declared(
        '  defaultLocale: en\n  fallbackLocale: de\n  locales: [en, de]\n'
      ),
      'locales/en.json': table({ 'menu.play': 'Play', 'menu.blank': '', 'menu.de': '' }),
      'locales/de.json': table({ 'menu.de': 'Nur Deutsch' }),
      'prefabs/hud.pix3scene': scene(
        '  - id: score\n    type: Label2D\n    properties:\n      label: Score\n'
      ),
      'scenes/a.pix3scene':
        labels('menu.play', 'menu.gone', 'menu.blank', 'menu.de') +
        '  - id: hud\n    instance: res://prefabs/hud.pix3scene\n    properties:\n      labelKey: hud.score\n',
    };
    const report = await run(files, { hydrate: false });
    const found = find(report, 'E_LOCALE_KEY');
    expect(found.map(d => [d.nodeId, d.path])).toEqual([
      ['l1', 'root[1].properties.labelKey'],
      ['l2', 'root[2].properties.labelKey'],
      ['hud', 'root[4].properties.labelKey'],
    ]);
    expect(found[0]).toMatchObject({
      file: 'scenes/a.pix3scene',
      line: 12,
      message: expect.stringContaining('nor in locales/de.json'),
    });
    // A run on one scene checks its keys; the tables only on whole-project runs.
    const some = await run(
      { ...files, 'locales/de.json': '{' },
      { hydrate: false, files: ['scenes/a.pix3scene'] }
    );
    expect(codesOf(some)).not.toContain('E_LOCALE_JSON');
    expect(codesOf(some).filter(code => code === 'E_LOCALE_KEY')).toHaveLength(4);
  });

  it('nothing is said without tables, or when the default table does not load', async () => {
    const unlocalised = await run(
      { 'scenes/a.pix3scene': labels('menu.play') },
      { hydrate: false }
    );
    expect(codesOf(unlocalised)).toEqual([]);
    const broken = await run(
      { 'locales/en.json': '{', 'scenes/a.pix3scene': labels('menu.play') },
      { hydrate: false }
    );
    expect(codesOf(broken)).toEqual(['E_LOCALE_JSON']);
  });
});

describe('level 1: sprite keys, locale sprites, script keys', () => {
  const X = 'xmlns="http://www.w3.org/2000/svg"';
  const table = (strings: Record<string, unknown>, sprites: Record<string, unknown> = {}) =>
    `${JSON.stringify({ $meta: { locale: 'x' }, strings, sprites }, null, 2)}\n`;
  const declared = (block: string): string => `${MANIFEST}localization:\n${block}`;

  it('E_/W_LOCALE_SPRITE_KEY: textureKey and stateTextureKeys against sprites, by whether the node has art of its own', async () => {
    const files = {
      'pix3project.yaml': declared(
        '  defaultLocale: en\n  fallbackLocale: de\n  locales: [en, de]\n'
      ),
      'sprites/logo.png': PNG,
      'sprites/logo-de.png': PNG,
      'locales/en.json': table({}, { 'logo.main': 'res://sprites/logo.png', 'logo.blank': '' }),
      'locales/de.json': table({}, { 'logo.de': 'res://sprites/logo-de.png' }),
      'prefabs/badge.pix3scene': scene(
        '  - id: badge\n    type: Sprite2D\n    properties:\n      texture: res://sprites/logo.png\n'
      ),
      'scenes/a.pix3scene': scene(
        [
          '  - id: ok\n    type: Sprite2D\n    properties:\n      textureKey: logo.main\n',
          '  - id: from-fallback\n    type: Sprite2D\n    properties:\n      textureKey: logo.de\n',
          '  - id: bare\n    type: Sprite2D\n    properties:\n      textureKey: logo.gone\n',
          '  - id: own\n    type: Sprite2D\n    properties:\n      texture: res://sprites/logo.png\n      textureKey: logo.blank\n',
          '  - id: play\n    type: Button2D\n    properties:\n      stateTextureKeys:\n        normal: logo.main\n        hover: btn.hover\n',
          '  - id: badge-1\n    instance: res://prefabs/badge.pix3scene\n    properties:\n      textureKey: badge.gone\n',
        ].join('')
      ),
    };
    const report = await run(files, { hydrate: false });
    expect(find(report, 'E_LOCALE_SPRITE_KEY')).toMatchObject([
      {
        file: 'scenes/a.pix3scene',
        nodeId: 'bare',
        path: 'root[2].properties.textureKey',
        line: 14,
        message: expect.stringContaining('nor in locales/de.json: the node has no texture'),
      },
    ]);
    expect(find(report, 'W_LOCALE_SPRITE_KEY').map(d => [d.nodeId, d.path])).toEqual([
      ['own', 'root[3].properties.textureKey'],
      ['play', 'root[4].properties.stateTextureKeys.hover'],
      ['badge-1', 'root[5].properties.textureKey'],
    ]);
    // Keys are checked on a run over one scene too; nothing without tables.
    const some = await run(files, { hydrate: false, files: ['scenes/a.pix3scene'] });
    expect(codesOf(some).filter(code => code.includes('SPRITE_KEY'))).toHaveLength(4);
    const { 'locales/en.json': _en, 'locales/de.json': _de, ...untabled } = files;
    const none = await run({ ...untabled, 'pix3project.yaml': MANIFEST }, { hydrate: false });
    expect(codesOf(none)).toEqual(['W_UNUSED_ASSET']); // logo-de.png, which only de.json named
  });

  it('E_MISSING_LOCALE_SPRITE: an image a table names that does not exist, in any locale; its SVGs get E_SVG_*', async () => {
    const report = await run(
      {
        'sprites/logo.png': PNG,
        'sprites/logo.svg': `<svg width="8" height="8"/>`,
        'sprites/ok.svg': `<svg ${X} width="8" height="8"/>`,
        'locales/en.json': table(
          {},
          {
            ok: 'res://sprites/logo.png',
            svg: 'res://sprites/ok.svg',
            web: 'https://cdn.example/logo.png',
            gone: 'res://sprites/gone.png',
            case: 'res://sprites/Logo.png',
          }
        ),
        'locales/de.json': table(
          {},
          { gone: 'sprites/gone-de.png', bad: 'res://sprites/logo.svg' }
        ),
      },
      { hydrate: false }
    );
    const found = find(report, 'E_MISSING_LOCALE_SPRITE');
    expect(found.map(d => [d.file, d.path])).toEqual([
      ['locales/de.json', 'sprites.gone'],
      ['locales/en.json', 'sprites.gone'],
      ['locales/en.json', 'sprites.case'],
    ]);
    expect(found[2]).toMatchObject({
      line: expect.any(Number),
      fix: 'the file is res://sprites/logo.png (case differs)',
    });
    expect(
      report.diagnostics.filter(d => d.code.startsWith('E_SVG')).map(d => [d.code, d.file, d.path])
    ).toEqual([['E_SVG_INVALID', 'locales/de.json', 'sprites.bad']]);
    // A run on some scenes does not read the tables' images.
    const some = await run(
      {
        'locales/en.json': table({}, { gone: 'res://sprites/gone.png' }),
        'scenes/a.pix3scene': scene('  - id: n\n    type: Node2D\n'),
      },
      { hydrate: false, files: ['scenes/a.pix3scene'] }
    );
    expect(codesOf(some)).toEqual([]);
  });

  it('E_LOCALE_SCRIPT_KEY: a literal key a script passes that has no text; trSprite → W_LOCALE_SPRITE_KEY; computed keys are not read', async () => {
    const files = {
      'pix3project.yaml': declared(
        '  defaultLocale: en\n  fallbackLocale: de\n  locales: [en, de]\n'
      ),
      'locales/en.json': table(
        { 'menu.play': 'Play', 'wave.other': '{count} waves', 'enemy.one': 'one enemy', blank: '' },
        { logo: 'res://sprites/logo.png' }
      ),
      'locales/de.json': table({ 'only.de': 'Nur Deutsch' }),
      'sprites/logo.png': PNG,
      'src/hud.ts': [
        'const loc = scene.localization;',
        "loc.tr('menu.play'); loc.tr('only.de'); loc.trPlural('wave', n); loc.trSprite('logo');",
        "loc.tr('menu.gone', { n: 1 });",
        'label.setTextKey("blank");',
        "loc.trPlural('enemy', n);",
        "loc.trSprite('logo.gone');",
        'loc.tr(key); loc.tr(`shop.${id}`);',
      ].join('\n'),
      'src/types.d.ts': "declare function tr(key: 'never.checked'): string;\n",
      // Not game code by the project-script rule: a test may call tr() with a key no table has.
      'scripts/Hud.spec.ts': "loc.tr('fake.in.spec');\n",
      'src/hud.test.ts': "loc.tr('fake.in.test');\n",
    };
    const report = await run(files, { hydrate: false });
    expect(find(report, 'E_LOCALE_SCRIPT_KEY').map(d => [d.file, d.line, d.fix])).toEqual([
      [
        'src/hud.ts',
        3,
        'add "menu.gone": "<text>" to "strings" of locales/en.json (and the other locales)',
      ],
      [
        'src/hud.ts',
        4,
        'add "blank": "<text>" to "strings" of locales/en.json (and the other locales)',
      ],
      [
        'src/hud.ts',
        5,
        'add "enemy.other": "<text>" to "strings" of locales/en.json (and the other locales)',
      ],
    ]);
    expect(find(report, 'E_LOCALE_SCRIPT_KEY')[0].message).toContain(
      `tr('menu.gone'): "menu.gone" has no text in locales/en.json nor in locales/de.json`
    );
    expect(find(report, 'W_LOCALE_SPRITE_KEY')).toMatchObject([
      { file: 'src/hud.ts', line: 6, message: expect.stringContaining('the script gets null') },
    ]);
    // Scripts are read on whole-project runs only, and not at all without tables.
    const some = await run(
      { ...files, 'scenes/a.pix3scene': scene('  - id: n\n    type: Node2D\n') },
      { hydrate: false, files: ['scenes/a.pix3scene'] }
    );
    expect(codesOf(some)).toEqual([]);
    const untabled = await run({ 'src/hud.ts': files['src/hud.ts'] }, { hydrate: false });
    expect(codesOf(untabled)).toEqual([]);
  });
});

describe('level 1: AnimatedSprite3D frames', () => {
  it('each frame exists and passes the SVG rules, however it is written; a non-texture entry is E_PROPERTY_TYPE', async () => {
    const report = await run(
      {
        'sprites/fx/1.png': PNG,
        'sprites/fx/2.svg': '<svg width="8" height="8"/>',
        'scenes/a.pix3scene': scene(
          [
            '  - id: fx',
            '    type: AnimatedSprite3D',
            '    properties:',
            '      frames:',
            '        - res://sprites/fx/1.png',
            '        - sprites/fx/1.png',
            '        - { url: sprites/fx/2.svg }',
            '        - res://sprites/fx/gone.png',
            '        - sprites/fx/gone-too.png',
            '        - { url: res://sprites/fx/gone-3.png }',
            '        - null',
            '        - ""',
            '',
          ].join('\n')
        ),
      },
      { hydrate: false }
    );
    expect(report.diagnostics.map(d => [d.code, d.path])).toEqual([
      ['E_SVG_INVALID', 'root[0].properties.frames[2].url'],
      ['E_MISSING_RESOURCE', 'root[0].properties.frames[3]'],
      ['E_MISSING_RESOURCE', 'root[0].properties.frames[4]'],
      ['E_MISSING_RESOURCE', 'root[0].properties.frames[5].url'],
      ['E_PROPERTY_TYPE', 'root[0].properties.frames[6]'],
      ['E_PROPERTY_TYPE', 'root[0].properties.frames[7]'],
    ]);
  });
});

describe('level 1: cutscenes', () => {
  const locale = (strings: object, voices: object = {}): string =>
    JSON.stringify({ strings, sprites: {}, voices }, null, 2);
  const voice = (file: string, seconds: number) => ({ file: `res://audio/${file}`, seconds });
  /** A scene whose player has one clip, with a virtual camera and a plain node below it. */
  const cutscene = (clip: object, brain = true): string =>
    scene(
      [
        '  - id: stage',
        '    type: Group',
        '    children:',
        '      - { id: cam, name: Main, type: Camera3D' +
          (brain ? ', components: [{ type: core:CameraBrain }] }' : ' }'),
        '      - id: cams',
        '        name: Cameras',
        '        type: Group',
        '        children: [{ id: close, name: Close, type: VirtualCamera3D }]',
        '    components:',
        '      - type: core:AnimationPlayer',
        '        config:',
        `          animations: { clips: [${JSON.stringify({ name: 'intro', duration: 5, ...clip })}] }`,
        '',
      ].join('\n')
    );
  const says = (...keys: object[]) => ({ kind: 'dialogue', keys });
  const check = (files: Record<string, string>) => run(files, { hydrate: false });

  it('a clip that talks and cuts as it should says nothing', async () => {
    const clip = {
      end: { line: 'b', edge: 'end', offset: 0.5 },
      tracks: [
        says(
          { time: 0, line: 'a', speaker: 'ann' },
          { time: 0, line: 'b', anchor: { line: 'a', edge: 'end', offset: 0.3 } }
        ),
        { kind: 'shot', keys: [{ time: 0, camera: 'Cameras/Close' }] },
      ],
    };
    const report = await check({
      'locales/en.json': locale({ a: 'One', b: 'Two', 'cast.ann': 'Ann' }),
      'scenes/a.pix3scene': cutscene(clip),
    });
    expect(report.diagnostics).toEqual([]);
  });

  it('conversations: links, nodes nobody comes to, clips, texts and names', async () => {
    const talk = {
      nodes: {
        a: { lines: [{ line: 'a', speaker: 'ann' }], choices: [{ line: 'lost', next: 'c' }] },
        b: { cutscene: 'stage/outro' },
      },
    };
    const files = {
      'locales/en.json': locale({ a: 'One' }),
      'scenes/a.pix3scene': cutscene({}),
      'dialogues/bad.json': '{',
      'dialogues/gate.json': JSON.stringify(talk, null, 2),
    };
    const report = await check(files);
    find(report, 'E_DIALOGUE');
    find(report, 'W_DIALOGUE_UNREACHABLE');
    find(report, 'W_SPEAKER_NAME');
    expect(report.diagnostics.map(d => [d.code, d.file, d.path]).sort()).toEqual([
      ['E_DIALOGUE', 'dialogues/bad.json', undefined],
      ['E_DIALOGUE', 'dialogues/gate.json', 'nodes.a.choices[0].next'],
      ['E_DIALOGUE', 'dialogues/gate.json', 'nodes.b.cutscene'],
      ['E_LOCALE_KEY', 'dialogues/gate.json', 'nodes.a.choices[0].line'],
      ['W_DIALOGUE_UNREACHABLE', 'dialogues/gate.json', 'nodes.b'],
      ['W_SPEAKER_NAME', 'dialogues/gate.json', 'nodes.a.lines[0].speaker'],
    ]);
    const good = { nodes: { a: { cutscene: 'stage/intro', lines: [{ line: 'a' }] } } };
    const clean = await check({
      'locales/en.json': files['locales/en.json'],
      'scenes/a.pix3scene': files['scenes/a.pix3scene'],
      'dialogues/gate.json': JSON.stringify(good),
    });
    expect(codesOf(clean)).toEqual([]);
  });

  it('E_CLIP_SHOT: a camera that is not there, not a virtual one, or nobody to look through it', async () => {
    const shot = (camera: string) => ({ tracks: [{ kind: 'shot', keys: [{ time: 0, camera }] }] });
    const report = await check({
      'scenes/a.pix3scene': cutscene(shot('Cameras/Far')),
      'scenes/b.pix3scene': cutscene(shot('Main')),
    });
    expect(find(report, 'E_CLIP_SHOT').map(d => [d.file, d.path])).toEqual(
      ['a', 'b'].map(name => [
        `scenes/${name}.pix3scene`,
        'root[0].components[0].config.animations.clips[0].tracks[0].keys[0].camera',
      ])
    );
    const blind = await check({ 'scenes/a.pix3scene': cutscene(shot('Cameras/Close'), false) });
    expect(find(blind, 'E_CLIP_SHOT')).toMatchObject([
      { message: expect.stringContaining('core:CameraBrain') },
    ]);
  });

  it('E_CLIP_ANCHOR: a line the clip has not, two that wait for each other; told once', async () => {
    const to = (line: string) => ({ anchor: { line, edge: 'end', offset: 0 } });
    const report = await check({
      'locales/en.json': locale({ a: 'One', b: 'Two' }),
      'locales/de.json': locale({ a: 'Eins', b: 'Zwei' }),
      'scenes/a.pix3scene': cutscene({ tracks: [says({ time: 0, line: 'a', ...to('gone') })] }),
      'scenes/b.pix3scene': cutscene({
        tracks: [says({ time: 0, line: 'a', ...to('b') }, { time: 1, line: 'b', ...to('a') })],
      }),
    });
    expect(find(report, 'E_CLIP_ANCHOR').map(d => d.file)).toEqual([
      'scenes/a.pix3scene',
      'scenes/b.pix3scene',
    ]);
  });

  it('W_CLIP_CUTS_LINE: the locale whose recording does not fit is named', async () => {
    const clip = { duration: 3, tracks: [says({ time: 1, line: 'a' })] };
    const files = {
      'audio/en.ogg': 'x',
      'audio/de.ogg': 'x',
      'locales/en.json': locale({ a: 'One' }, { a: voice('en.ogg', 1.5) }),
      'locales/de.json': locale({ a: 'Eins' }, { a: voice('de.ogg', 3) }),
    };
    const report = await check({ ...files, 'scenes/a.pix3scene': cutscene(clip) });
    const [cut, ...more] = find(report, 'W_CLIP_CUTS_LINE');
    expect(cut.message).toContain('by 1.0 s in de.');
    expect(more).toEqual([]);
    const loop = await check({ ...files, 'scenes/a.pix3scene': cutscene({ ...clip, loop: true }) });
    expect(codesOf(loop)).toEqual([]);
  });

  it('a line without text is E_LOCALE_KEY, in a clip or among the recordings; without locales it is the text', async () => {
    const clip = { tracks: [says({ time: 0, line: 'lost' })] };
    const report = await check({
      'audio/a.ogg': 'x',
      'locales/en.json': locale({ a: 'One' }, { a: voice('a.ogg', 1), mute: voice('a.ogg', 1) }),
      'scenes/a.pix3scene': cutscene(clip),
    });
    expect(find(report, 'E_LOCALE_KEY').map(d => [d.file, d.path])).toEqual([
      ['locales/en.json', 'voices.mute'],
      [
        'scenes/a.pix3scene',
        'root[0].components[0].config.animations.clips[0].tracks[0].keys[0].line',
      ],
    ]);
    const plain = await check({ 'scenes/a.pix3scene': cutscene(clip) });
    expect(codesOf(plain)).toEqual([]);
  });

  it('E_MISSING_VOICE, W_VOICE_SECONDS and the shape of voices', async () => {
    const root = makeProject({
      'locales/en.json': locale(
        { ok: 'a', off: 'b', gone: 'c', bad: 'd' },
        { ok: voice('one.wav', 1), off: voice('one.wav', 2), gone: voice('two.wav', 1), bad: 'one' }
      ),
    });
    mkdirSync(join(root, 'audio'));
    writeFileSync(join(root, 'audio/one.wav'), encodeWav16(new Float32Array(8000), 8000));
    const report = await validateProject({ projectRoot: root, hydrate: false });
    expect(find(report, 'E_MISSING_VOICE').map(d => d.path)).toEqual(['voices.gone']);
    expect(find(report, 'W_VOICE_SECONDS')).toMatchObject([
      { path: 'voices.off.seconds', fix: '"seconds": 1.00', line: expect.any(Number) },
    ]);
    expect(find(report, 'E_LOCALE_VALUE').map(d => d.path)).toEqual(['voices.bad']);
    // The recording is in use: not a W_UNUSED_ASSET.
    expect(codesOf(report)).toHaveLength(3);
  });
});

describe('fixture coverage', () => {
  it('covers every diagnostic code', () => {
    expect(Object.keys(DIAGNOSTIC_CODES).filter(code => !covered.has(code))).toEqual([]);
  });
});
