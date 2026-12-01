import { describe, expect, it } from 'vitest';
import { hasMirroredCopy, mirrorDecalsToOtherSide, oppositeSide, type Decal } from '@tokusya/shared';

function decal(overrides: Partial<Decal> = {}): Decal {
  return {
    id: 'd1',
    name: '遐蝶立绘',
    url: '/files/x.png',
    surface: 'left',
    u: 0.28,
    v: 0.04,
    width: 0.2158,
    height: 0.95,
    rotation: 12,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    panelId: 'front-door-l',
    ...overrides,
  } as Decal;
}

describe('左右镜像构图', () => {
  it('left/right 互为镜像面，其它面返回 undefined', () => {
    expect(oppositeSide('left')).toBe('right');
    expect(oppositeSide('right')).toBe('left');
    expect(oppositeSide('hood')).toBeUndefined();
  });

  it('位置取反、图案翻转、旋转取反，v 与尺寸保持不变', () => {
    const out = mirrorDecalsToOtherSide([decal()], 'left', { makeId: () => 'm1' });
    const m = out.find((d) => d.id === 'm1')!;

    expect(m.surface).toBe('right');
    expect(m.u).toBeCloseTo(-0.28, 4);
    expect(m.v).toBeCloseTo(0.04, 4); // 上下不翻
    expect(m.width).toBeCloseTo(0.2158, 4);
    expect(m.height).toBeCloseTo(0.95, 4);
    expect(m.rotation).toBeCloseTo(-12, 2);
    expect(m.flipX).toBe(true); // 真正镜面外观
  });

  it('板件 id 跟着换边：front-door-l → front-door-r', () => {
    const out = mirrorDecalsToOtherSide([decal()], 'left', { makeId: () => 'm1' });
    expect(out.find((d) => d.id === 'm1')!.panelId).toBe('front-door-r');
  });

  it('只搬指定侧面的贴花，其它面不动', () => {
    const hood = decal({ id: 'h1', surface: 'hood', name: '引擎盖' });
    const out = mirrorDecalsToOtherSide([decal(), hood], 'left', { makeId: () => 'm1' });
    expect(out.find((d) => d.id === 'h1')).toMatchObject({ surface: 'hood', u: 0.28 });
  });

  it('重复镜像不会堆叠：同名镜像会被替换', () => {
    const once = mirrorDecalsToOtherSide([decal()], 'left', { makeId: () => 'm1' });
    const twice = mirrorDecalsToOtherSide(once, 'left', { makeId: () => 'm2' });
    const onRight = twice.filter((d) => d.surface === 'right');
    expect(onRight).toHaveLength(1);
    expect(onRight[0].id).toBe('m2');
  });

  it('flipArtwork=false 时只搬位置、不翻图案', () => {
    const out = mirrorDecalsToOtherSide([decal({ flipX: false })], 'left', {
      makeId: () => 'm1',
      flipArtwork: false,
    });
    expect(out.find((d) => d.id === 'm1')!.flipX).toBe(false);
  });

  it('hasMirroredCopy 能识别是否已镜像过', () => {
    const before = [decal()];
    expect(hasMirroredCopy(before, 'left')).toBe(false);
    const after = mirrorDecalsToOtherSide(before, 'left', { makeId: () => 'm1' });
    expect(hasMirroredCopy(after, 'left')).toBe(true);
  });
});
