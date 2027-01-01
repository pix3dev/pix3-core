import { describe, expect, it } from 'vitest';
import { AmbientLightNode } from '../nodes/3D/AmbientLightNode';
import { Camera3D } from '../nodes/3D/Camera3D';
import { GeometryMesh } from '../nodes/3D/GeometryMesh';
import { MeshInstance } from '../nodes/3D/MeshInstance';
import { PointLightNode } from '../nodes/3D/PointLightNode';
import { Sprite3D } from '../nodes/3D/Sprite3D';
import { NodeBase } from '../nodes/NodeBase';
import { Node2D } from '../nodes/Node2D';
import { PostProcess } from '../nodes/PostProcess';
import { WorldEnvironment, type WorldEnvironmentProps } from '../nodes/WorldEnvironment';
import { collectRenderabilityIssues } from './renderability-lint';

const cube = (id = 'cube'): GeometryMesh =>
  new GeometryMesh({ id, name: id, geometry: 'box', size: [1, 1, 1] });

const camera = (): Camera3D => new Camera3D({ id: 'cam', name: 'Camera' });

const codes = (nodes: NodeBase[]): string[] =>
  collectRenderabilityIssues(nodes).map(issue => issue.code);

describe('renderability lint', () => {
  it('reproduces the incident: lit cube, camera, and a light that loaded inert', () => {
    // What the failed session produced: a "light" under a name the loader does not build, so it
    // became a bare NodeBase that lights nothing. (`DirectionalLight3D`, the spelling that actually
    // sank that session, is an alias now and loads a real light — see node-type-registry.spec.)
    const inertLight = new NodeBase({
      id: 'sun',
      name: 'Sun',
      type: 'DirectionalLightSource',
      properties: {},
      metadata: {},
    });
    const issues = collectRenderabilityIssues([cube(), camera(), inertLight]);

    expect(issues.map(issue => issue.code)).toEqual(['lit-material-no-light', 'inert-nodes']);
    expect(issues[0].message).toContain('render black');
    expect(issues[0].nodeIds).toEqual(['cube']);
    // The second issue must name the typo AND the fix, or the agent has to guess twice.
    expect(issues[1].message).toContain('DirectionalLightSource');
    expect(issues[1].message).toContain('DirectionalLightNode');
  });

  it('is quiet once a real light is present', () => {
    const light = new AmbientLightNode({ id: 'amb', name: 'Ambient' });
    expect(codes([cube(), camera(), light])).toEqual([]);
  });

  it('does not count a hidden light, or complain about a hidden mesh', () => {
    const light = new AmbientLightNode({ id: 'amb', name: 'Ambient' });
    light.visible = false;
    expect(codes([cube(), camera(), light])).toContain('lit-material-no-light');

    const hiddenCube = cube('hidden');
    hiddenCube.visible = false;
    expect(codes([hiddenCube, camera()])).toEqual([]);
  });

  it('stays quiet for an unlit 3D scene', () => {
    // Sprite3D is MeshBasicMaterial — a scene of sprites needs no light, and warning here would
    // train everyone to ignore the lint.
    const sprite = new Sprite3D({ id: 'sprite', name: 'Sprite' });
    expect(codes([sprite, camera()])).toEqual([]);
  });

  it('stays quiet for lit parts under a baking core:MergeStatic, not for a moving one', () => {
    // A baked group is drawn unlit (light in its vertex colours); a part a component moves is
    // left out of the merge and still needs a light.
    const group = new NodeBase({
      id: 'model',
      name: 'model',
      type: 'Node3D',
      properties: {},
      metadata: {},
    });
    (group.components as unknown[]).push({ type: 'core:MergeStatic', config: { bake: true } });
    group.add(cube('wall'));
    expect(codes([group, camera()])).toEqual([]);
    const spinner = new NodeBase({
      id: 'spin',
      name: 'spin',
      type: 'Node3D',
      properties: {},
      metadata: {},
    });
    (spinner.components as unknown[]).push({ type: 'core:Rotate', config: {} });
    spinner.add(cube('sail'));
    group.add(spinner);
    expect(codes([group, camera()])).toEqual(['lit-material-no-light']);
  });

  it('stays quiet for a MeshInstance whose model file is all unlit, though it is not loaded', () => {
    // The CLI's check never loads a GLB: `isUnlitModel` reads its materials from the file.
    const ship = new MeshInstance({ id: 'ship', name: 'ship', src: 'res://models/ship.glb' });
    expect(codes([ship, camera()])).toEqual(['lit-material-no-light']);
    const issues = collectRenderabilityIssues([ship, camera()], {
      isUnlitModel: src => src === 'res://models/ship.glb',
    });
    expect(issues).toEqual([]);
  });

  it('flags 3D content with no camera', () => {
    const light = new AmbientLightNode({ id: 'amb', name: 'Ambient' });
    const issues = collectRenderabilityIssues([cube(), light]);
    expect(issues.map(issue => issue.code)).toEqual(['no-camera-3d']);
    expect(issues[0].message).toContain('Camera3D');
  });

  it('ignores a pure 2D scene entirely', () => {
    const node = new Node2D({ id: 'root2d', name: 'Root', properties: {}, metadata: {} });
    expect(codes([node])).toEqual([]);
  });

  it('treats Group as a legitimate bare NodeBase, not an inert node', () => {
    const group = new NodeBase({
      id: 'group',
      name: 'Group',
      type: 'Group',
      properties: {},
      metadata: {},
    });
    expect(codes([group])).toEqual([]);
  });

  it('advises against PBR on a mobile budget, without calling it broken', () => {
    const light = new AmbientLightNode({ id: 'amb', name: 'Ambient' });
    const issues = collectRenderabilityIssues([cube(), camera(), light], {
      targetPlatform: 'mobile',
    });

    expect(issues.map(issue => issue.code)).toEqual(['pbr-on-mobile']);
    expect(issues[0].severity).toBe('advice');
    expect(issues[0].message).toContain('lambert');
  });

  it('says nothing about PBR on desktop, or with no platform to judge against', () => {
    const light = new AmbientLightNode({ id: 'amb', name: 'Ambient' });
    expect(
      collectRenderabilityIssues([cube(), camera(), light], { targetPlatform: 'desktop' })
    ).toEqual([]);
    expect(collectRenderabilityIssues([cube(), camera(), light])).toEqual([]);
  });

  it('marks the draw-blocking findings as blocking', () => {
    const issues = collectRenderabilityIssues([cube()], { targetPlatform: 'mobile' });
    const blocking = issues.filter(issue => issue.severity === 'blocking').map(issue => issue.code);

    expect(blocking).toEqual(['lit-material-no-light', 'no-camera-3d']);
  });

  it('reports the true count while capping the listed ids', () => {
    const cubes = Array.from({ length: 12 }, (_, i) => cube(`cube-${i}`));
    const [issue] = collectRenderabilityIssues([...cubes, camera()]);
    expect(issue.code).toBe('lit-material-no-light');
    expect(issue.nodeCount).toBe(12);
    expect(issue.nodeIds).toHaveLength(8);
  });
});

describe('renderability lint: WorldEnvironment', () => {
  const world = (props: Partial<WorldEnvironmentProps> = {}, id = 'env'): WorldEnvironment =>
    new WorldEnvironment({ id, name: id, ...props });

  it('is quiet about one that works', () => {
    expect(
      codes([camera(), world({ fog: 'linear', toneMapping: 'neutral', exposure: 1.2 })])
    ).toEqual([]);
  });

  it('names the ones past the first visible, which wins', () => {
    const hidden = world({}, 'hidden');
    hidden.visible = false;
    const issues = collectRenderabilityIssues([
      camera(),
      hidden,
      world({}, 'first'),
      world({ exposure: 2 }, 'second'),
    ]);
    expect(issues).toMatchObject([
      { code: 'extra-world-environment', severity: 'advice', nodeIds: ['second'] },
    ]);
    expect(issues[0].message).toContain('"first"');
  });

  it('says it does nothing without a 3D camera, once', () => {
    expect(codes([world()])).toEqual(['world-environment-no-camera']);
    const post = new PostProcess({ id: 'post', name: 'Post' });
    expect(codes([world(), post])).toEqual([]);
    post.affect2D = false; // no composer without a 3D camera then
    expect(codes([world(), post])).toEqual(['world-environment-no-camera']);
    // Of two the runner takes the last root, a hidden one too.
    const first = new PostProcess({ id: 'first', name: 'First' });
    expect(codes([world(), first, post])).toEqual(['world-environment-no-camera']);
    expect(codes([world(), post, first])).toEqual([]);
    first.visible = false;
    expect(codes([world(), post, first])).toEqual([]);
    // The blocking finding names the camera already.
    expect(codes([world(), new Sprite3D({ id: 'sprite', name: 'Sprite' })])).toEqual([
      'no-camera-3d',
    ]);
  });

  it('counts the light of the background as a light', () => {
    const box = new GeometryMesh({ id: 'box', name: 'Box' });
    const node = world({ environmentIntensity: 1 });
    expect(codes([camera(), node, box])).toEqual([]);
    node.environmentIntensity = 0;
    expect(codes([camera(), node, box])).toEqual(['lit-material-no-light']);
    // The second one has no effect, so no light either.
    expect(codes([camera(), node, world({ environmentIntensity: 1 }), box])).toEqual([
      'lit-material-no-light',
      'extra-world-environment',
    ]);
  });

  it('says a sky is not for an orthographic camera', () => {
    const flat = new Camera3D({ id: 'flat', name: 'Flat', projection: 'orthographic' });
    expect(collectRenderabilityIssues([flat, world({ background: 'sky' })])).toMatchObject([
      { code: 'sky-orthographic-camera', severity: 'advice', nodeIds: ['flat'] },
    ]);
    expect(codes([flat, world()])).toEqual([]);
    expect(codes([camera(), world({ background: 'sky' })])).toEqual([]);
    // Without a picture the background is a plain colour.
    expect(codes([flat, world({ background: 'image' })])).toEqual([]);
    expect(codes([flat, world({ background: 'image', backgroundImage: 'res://a.jpg' })])).toEqual([
      'sky-orthographic-camera',
    ]);
  });

  it('says exposure needs an operator', () => {
    expect(codes([camera(), world({ exposure: 1.5 })])).toEqual(['exposure-without-tone-mapping']);
  });

  it('names the point lights a VSM shadow map leaves without a shadow', () => {
    const lamp = new PointLightNode({ id: 'lamp', name: 'Lamp' });
    const nodes = [camera(), world({ shadowType: 'vsm' }), lamp];
    lamp.light.castShadow = false;
    expect(codes(nodes)).toEqual([]);
    lamp.light.castShadow = true;
    expect(collectRenderabilityIssues(nodes)).toMatchObject([
      { code: 'vsm-point-light', nodeIds: ['lamp'] },
    ]);
  });

  it('takes tone mapping behind a PostProcess: its composer maps too', () => {
    const post = new PostProcess({ id: 'post', name: 'Post' });
    expect(codes([camera(), world({ toneMapping: 'aces' }), post])).toEqual([]);
  });

  it('says a PostProcess with nothing but antialias does nothing', () => {
    const post = new PostProcess({ id: 'post', name: 'Post', antialias: 'fxaa' });
    expect(codes([post])).toEqual([]);
    post.bloomEnabled = false;
    expect(collectRenderabilityIssues([post])).toMatchObject([
      { code: 'antialias-without-effect', severity: 'advice', nodeIds: ['post'] },
    ]);
    post.antialias = 'off';
    expect(codes([post])).toEqual([]);
  });
});
