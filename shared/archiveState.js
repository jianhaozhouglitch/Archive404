// 《第404号档案馆》跨场景记忆档案状态管理
// 支持展厅与各章节（room / golconda / cafe）之间无缝同步修复进度与记忆信物

export const STORAGE_KEY = 'archive404_memory_state_v1';

/**
 * 章节注册表
 * 当第二关《戈尔康达》开发完成后，将 golconda.url 设置为 './golconda/index.html'
 * 并将 golconda.ready 设为 true，即可直接从展厅无缝入画跳转。
 */
export const CHAPTERS = [
  {
    id: 'bedroom',
    index: 0,
    roman: 'I',
    title: '阿尔勒的卧室',
    artist: '文森特·梵高 · 1888',
    stageLabel: '第一阶段 · 童年与青年',
    wall: 'west',
    relicId: 'key',
    relicName: '黄铜旧钥匙',
    relicDesc: '老画家记忆深处最安稳的精神庇护所。',
    paintingPath: './gallery/assets/bedroom.jpg',
    url: './room/index.html',
    ready: true,
    accentHex: '#e6b85c',
    swirlColors: ['#f0c654', '#396aa3', '#b84737', '#669458', '#f6e19b']
  },
  {
    id: 'golconda',
    index: 1,
    roman: 'II',
    title: '戈尔康达',
    artist: '勒内·马格里特 · 1953',
    stageLabel: '第二阶段 · 中年迷惘期',
    wall: 'south',
    relicId: 'musicbox',
    relicName: '卡带式八音盒机芯',
    relicDesc: '无数圆顶礼帽绅士悬浮在城市上空，唯有微光指引归途。',
    paintingPath: './gallery/assets/golconda.jpg',
    url: './golconda/index.html',
    ready: true,
    accentHex: '#8fb4cf',
    swirlColors: ['#8bb6d6', '#252930', '#9f5243', '#dce4ec', '#c5a66c']
  },
  {
    id: 'nighthawks',
    index: 2,
    roman: 'III',
    title: '夜游者',
    artist: '爱德华·霍珀 · 1942',
    stageLabel: '第三阶段 · 孤独晚年',
    wall: 'east',
    relicId: 'ring',
    relicName: '素圈银戒指',
    relicDesc: '深夜街角微弱的暖光里，遗忘也无法抹去的爱意。',
    paintingPath: './gallery/assets/nighthawks.jpg',
    url: './cafe/index.html',
    ready: true,
    accentHex: '#d9a462',
    swirlColors: ['#e8a855', '#173832', '#0f1c1d', '#9e3e33', '#f4d9a6']
  }
];

export const CHAPTER_MAP = Object.fromEntries(CHAPTERS.map(c => [c.id, c]));

export function createInitialState() {
  return {
    restored: {
      bedroom: false,
      golconda: false,
      nighthawks: false
    },
    placedRelics: {
      key: false,
      musicbox: false,
      ring: false
    },
    epilogueTriggered: false,
    epilogueCompleted: false,
    visitedGallery: false,
    muted: false
  };
}

export function loadState() {
  const base = createInitialState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    return {
      ...base,
      ...parsed,
      restored: { ...base.restored, ...(parsed.restored || {}) },
      placedRelics: { ...base.placedRelics, ...(parsed.placedRelics || {}) }
    };
  } catch {
    return base;
  }
}

export function saveState(state) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('Archive404 state save skipped:', err);
  }
  return state;
}

export function resetState() {
  const fresh = createInitialState();
  saveState(fresh);
  return fresh;
}

export function markChapterRestored(chapterId) {
  const state = loadState();
  if (chapterId in state.restored) {
    state.restored[chapterId] = true;
    saveState(state);
  }
  return state;
}

export function markRelicPlaced(relicId) {
  const state = loadState();
  if (relicId in state.placedRelics) {
    state.placedRelics[relicId] = true;
    saveState(state);
  }
  return state;
}

export function getRestoredCount(state) {
  return CHAPTERS.reduce((acc, ch) => acc + (state.restored[ch.id] ? 1 : 0), 0);
}

export function isAllRestored(state) {
  return CHAPTERS.every(ch => Boolean(state.restored[ch.id]));
}

export function getPlacedCount(state) {
  return Object.values(state.placedRelics).filter(Boolean).length;
}

export function isAllRelicsPlaced(state) {
  return Boolean(state.placedRelics.key && state.placedRelics.musicbox && state.placedRelics.ring);
}

export function getCollectedRelics(state) {
  return CHAPTERS.filter(ch => state.restored[ch.id]).map(ch => ({
    id: ch.relicId,
    name: ch.relicName,
    chapterId: ch.id,
    placed: Boolean(state.placedRelics[ch.relicId])
  }));
}

export function unlockAllForPreview() {
  const state = loadState();
  state.restored = { bedroom: true, golconda: true, nighthawks: true };
  state.placedRelics = { key: false, musicbox: false, ring: false };
  state.epilogueCompleted = false;
  saveState(state);
  return state;
}
