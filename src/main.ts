import build from 'virtual:build-info';
import type { BuildInfo } from '../build/build-info';
import { loadConfig, chariotParams, tiltParams, type GameConfig } from './config';
import { valueAt } from './config/overrides';
import {
  chooseSteer,
  createKeyboardSteer,
  createPointerSteer,
  rampSteer,
  type SteerReading,
} from './input/steering';
import { createTiltSteer, type TiltSteer } from './input/tilt';
import { createStage } from './scene';
import * as THREE from 'three';
import { createSound } from './audio/sound';
import { DEPARTURES, FACTS, pickFact } from './content/facts';
import { buildChariots, type ChariotModels } from './render/chariots';
import { advanceGait, type Gait } from './render/gait';
import { buildGates } from './render/gates';
import { buildLapCounters } from './render/lap-counters';
import { buildWreckage } from './render/wreckage';
import { interpolateChariot, startChariot, type ChariotState } from './sim/chariot';
import { createFixedClock } from './sim/clock';
import { FACTIONS, isFactionId, rivalsFor, type FactionId } from './sim/factions';
import {
  browserStorage,
  forgetChoices,
  DIFFICULTIES,
  initialChoices,
  isDifficulty,
  saveChoices,
  type Choices,
  type Difficulty,
} from './ui/choices';
import { createRacer, placeOf, standings, stepField, type Racer } from './sim/field';
import {
  currentLap,
  formatTime,
  ordinal,
  roman,
  startRace,
  startStagger,
  type RaceState,
} from './sim/race';
import { advance, curvature } from './sim/track';
import { separation } from './sim/pack';
import { createBrain } from './sim/rival';
import type { Wreck } from './sim/wreckage';
import {
  displayMode,
  enterFullscreenLandscape,
  fitInstalledViewport,
  isInstalled,
  isIPhone,
  safeAreaInsets,
  watchOrientation,
  watchZoom,
} from './ui/display';
import { createFrameStats } from './ui/frame-stats';
import { allBests, forgetBests, keepFaster, recordTime } from './ui/records';
import { setUpSharing } from './ui/shared';
import { setUpYourData } from './ui/your-data';
import { setUpUpdates, type OfflineStatus } from './ui/updates';
import { indicatorFor } from './ui/indicators';
import { createOverlay, describeGpu, type OverlaySnapshot } from './ui/overlay';

declare global {
  interface Window {
    /** Read-only hooks for end-to-end tests and debugging. */
    chariot?: {
      config: GameConfig;
      build: BuildInfo;
      frames: number;
      phase: 'menu' | 'gates' | 'racing';
      started: boolean;
      /** True while a touch device is held upright and the rotate prompt shows. */
      paused: boolean;
      /** The chariot as last rendered; see sim/chariot.ts. */
      state: ChariotState;
      /** The player's faction and difficulty, from the start screen. */
      choices: Choices;
      /** Laps, timing and finish; see sim/race.ts. */
      race: RaceState;
      lapsCounted: number;
      sound: string;
      announced: string;
      pausedByPlayer: boolean;
      offline: OfflineStatus;
      lastResult: { place: number; time: number; isBest: boolean } | null;
      /** Wreckage on the track; see sim/wreckage.ts. */
      wrecks: Wreck[];
      /** Every chariot, the player first, with its place in the race. */
      field: { faction: string; progress: number; lane: number; place: number; crashes: number }[];
      input: SteerReading;
      tilt: Pick<TiltSteer, 'status' | 'angle' | 'neutral'>;
      /** Draw calls in the last rendered frame. */
      drawCalls: number;
    };
  }
}

/** How often the overlay text refreshes, in milliseconds. */
const OVERLAY_REFRESH_MS = 250;

const { config, warnings, applied } = loadConfig(location.search);
for (const warning of warnings) console.warn(warning);
for (const { key, source } of applied) console.debug('config %s overridden from %s', key, source);

const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const fps = document.querySelector<HTMLDivElement>('#fps')!;
fps.hidden = !config.debug.show_fps;

const stage = createStage(canvas, config);
const chariot = chariotParams(config);
const keyboard = createKeyboardSteer(window);
const pointer = createPointerSteer(canvas);
const tilt = createTiltSteer(tiltParams(config));

// The player's choices: faction and difficulty, from the start screen. A
// setting given in the URL wins over what the player chose last time.
const storage = browserStorage();
const explicitly = (key: string) => applied.some((a) => a.key === key && a.source === 'URL');
let defaultFaction: FactionId = 'prasina';
if (isFactionId(config.race.faction)) {
  defaultFaction = config.race.faction;
} else {
  console.warn('Unknown faction "%s" in race.faction; racing for prasina', config.race.faction);
}
let defaultDifficulty: Difficulty = 'normal';
if (isDifficulty(config.rivals.difficulty)) {
  defaultDifficulty = config.rivals.difficulty;
} else {
  console.warn('Unknown difficulty "%s" in rivals.difficulty; using normal', config.rivals.difficulty);
}
let choices: Choices = initialChoices(
  { faction: defaultFaction, difficulty: defaultDifficulty, sound: config.audio.enabled },
  {
    ...(explicitly('race.faction') ? { faction: defaultFaction } : {}),
    ...(explicitly('rivals.difficulty') ? { difficulty: defaultDifficulty } : {}),
    ...(explicitly('audio.enabled') ? { sound: config.audio.enabled } : {}),
  },
  storage,
);
const sound = createSound(config.audio.volume, choices.sound);

/**
 * A fresh field in the starting gates, from a standstill: the player first,
 * then the rivals. Outer chariots start a little further forward.
 */
function newField(): Racer[] {
  const start = config.debug.start_progress;
  const skill = config.rivals.skill * DIFFICULTIES[choices.difficulty].skill;
  const rivals = rivalsFor(choices.faction, config.rivals.count, skill);
  const insideLane = Math.min(config.chariot.start_lane, ...rivals.map((r) => r.startLane));
  const startAt = (lane: number) =>
    startChariot(advance(stage.track, start, lane, startStagger(lane, insideLane)), lane);
  return [
    createRacer(choices.faction, startAt(config.chariot.start_lane), chariot),
    ...rivals.map((r) =>
      createRacer(
        r.faction,
        startAt(r.startLane),
        { ...chariot, cruiseSpeed: chariot.cruiseSpeed * r.personality.skill },
        createBrain(r.personality),
      ),
    ),
  ];
}

const fieldSetup = {
  track: stage.track,
  laps: config.race.laps,
  slipstreamBoost: config.rivals.slipstream_boost,
  wreckage: { lifetime: config.wreckage.lifetime, minSpeed: config.wreckage.min_speed },
};
/** Wreckage on the track at the start: none, unless placed for testing. */
function startingWrecks(): Wreck[] {
  const at = config.debug.wreck_at;
  return at >= 0 ? [{ progress: at, lane: 0, owner: -1, age: 0 }] : [];
}

const factionHex = (faction: string) => FACTIONS[faction as FactionId].hex;
const gates = buildGates(stage.track, 4);
stage.scene.add(gates.group);
const lapCounters = buildLapCounters(stage.track);
stage.scene.add(lapCounters.group);
const wreckage = buildWreckage(stage.track);
stage.scene.add(wreckage.group);
const colourOfRacer = (i: number) => factionHex(current[i]?.faction ?? 'albata');

let previous: Racer[] = [];
let current: Racer[] = [];
let wrecks: Wreck[] = [];
let models: ChariotModels | undefined;
/** Each team's place in its galloping stride. */
let gaits: Gait[] = [];
let markers: HTMLElement[] = [];

/** Builds the rivals' models and edge markers for the current field. */
function buildFieldView(): void {
  if (models) {
    stage.scene.remove(models.group);
    models.group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    });
  }
  models = buildChariots(stage.track, current.map((r) => factionHex(r.faction)));
  gaits = current.map(() => ({ phase: 0, strength: 0 }));
  // The player's own chariot is drawn as its horses, ahead of the camera.
  current.forEach((r, i) => models!.place(i, r.chariot, gaits[i]!, i === 0));
  stage.scene.add(models.group);

  // A marker at the screen edge for each rival beside or behind the player.
  for (const marker of markers) marker.remove();
  markers = current.slice(1).map((r) => {
    const marker = document.createElement('div');
    marker.className = 'edge-marker';
    marker.dataset.faction = r.faction;
    marker.style.color = `#${factionHex(r.faction).toString(16).padStart(6, '0')}`;
    marker.hidden = true;
    document.querySelector('#edge-markers')!.append(marker);
    return marker;
  });
}

function updateMarkers(): void {
  const player = current[0]!.chariot;
  markers.forEach((marker, k) => {
    const show = hooks.started && current[0]!.race.phase === 'racing';
    const mark = show ? indicatorFor(separation(stage.track, player, current[k + 1]!.chariot)) : null;
    marker.hidden = mark === null;
    if (!mark) return;
    marker.dataset.side = mark.side;
    marker.style.opacity = (0.25 + 0.75 * mark.strength).toFixed(2);
    marker.style.top = `${(40 + 35 * mark.behind).toFixed(1)}%`;
  });
}

type Phase = 'menu' | 'gates' | 'racing';
let phase: Phase = 'menu';
/** Seconds since the gates phase began, or since the mappa dropped. */
let sincePhase = 0;
const mappa = document.querySelector<HTMLElement>('#mappa')!;

const hooks = {
  config,
  build,
  frames: 0,
  /** menu: on the start screen; gates: waiting for the mappa; racing: under way. */
  phase: phase as Phase,
  started: false,
  paused: false,
  choices,
  state: startChariot(0, 0),
  race: startRace(),
  wrecks,
  /** Laps counted off by the eggs and dolphins on the spina (the leader's). */
  lapsCounted: -1,
  /** Offline play: off, installing, ready, or update (a new version is waiting). */
  offline: 'off' as OfflineStatus,
  /** True while the player has paused the race. */
  pausedByPlayer: false,
  /** The last Latin announcement shown, for tests. */
  announced: '',
  /** The state of the sound: off until the first tap, then running. */
  sound: 'off',
  /** The player's last finish: place, time and whether it was a best. */
  lastResult: null as { place: number; time: number; isBest: boolean } | null,
  field: [] as { faction: string; progress: number; lane: number; place: number; crashes: number }[],
  input: { steer: 0, source: 'none' } as SteerReading,
  tilt,
  drawCalls: 0,
};
window.chariot = hooks;

/** Shows a fact about the real races, checked against a source. */
function showFact(element: Element): void {
  const fact = pickFact(Math.random());
  element.textContent = fact.text;
}

/** Puts every chariot back on the start line, as the player has chosen. */
function resetField(): void {
  showFact(document.querySelector('#start-fact')!);
  previous = current = newField();
  wrecks = startingWrecks();
  hooks.wrecks = wrecks;
  hooks.state = current[0]!.chariot;
  hooks.race = current[0]!.race;
  shownCrashes = 0;
  lastLapAnnounced = false;
  buildFieldView();
  gates.setStalls(current.map((r) => r.chariot));
  phase = 'menu';
  hooks.phase = phase;
  hooks.started = false;
  mappa.hidden = true;
}

/**
 * The start: the chariots wait in the starting gates while the magistrate
 * holds up the mappa; when he drops it, the gates fly open and the race is on.
 */
function enterGates(): void {
  phase = 'gates';
  hooks.phase = phase;
  sincePhase = 0;
  mappa.hidden = false;
  mappa.classList.remove('dropped');
  hud.hidden = false;
}

const banner = document.querySelector<HTMLElement>('#banner')!;
let bannerTimer: number | undefined;

/** Announces something briefly in Latin, with the English beneath. */
function announce(latin: string, english: string): void {
  banner.querySelector('.latin')!.textContent = latin;
  banner.querySelector('.english')!.textContent = english;
  banner.hidden = true;
  void banner.offsetWidth; // Restart the animation.
  banner.hidden = false;
  hooks.announced = latin;
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => {
    banner.hidden = true;
  }, 1800);
}

function dropMappa(): void {
  phase = 'racing';
  hooks.phase = phase;
  hooks.started = true;
  sincePhase = 0;
  mappa.classList.add('dropped');
  // The real signals: the dropped mappa and a blast on the tuba. (No spoken
  // command at the start is recorded.)
  sound.tuba();
  sound.roar();
}

stage.resize();
window.addEventListener('resize', stage.resize);

fitInstalledViewport();
watchZoom();
document.querySelector<HTMLElement>('#install-hint')!.hidden = !isIPhone() || isInstalled();
watchOrientation(document.querySelector<HTMLElement>('#rotate')!, (paused) => {
  hooks.paused = paused;
});

const startScreen = document.querySelector<HTMLElement>('#start')!;
const factionButtons = [...startScreen.querySelectorAll<HTMLButtonElement>('[data-faction]')];
const difficultyButtons = [...startScreen.querySelectorAll<HTMLButtonElement>('[data-difficulty]')];

const soundToggle = document.querySelector<HTMLButtonElement>('#sound-toggle')!;

// The About screen: every fact with its source, and where the game departs
// from history.
const aboutScreen = document.querySelector<HTMLElement>('#about')!;
/** While it is open, a keyboard or screen reader cannot reach what is behind it. */
function showAbout(open: boolean): void {
  aboutScreen.hidden = !open;
  startScreen.inert = open;
  if (!open) document.querySelector<HTMLElement>('#about-button')!.focus();
}
document.querySelector('#about-facts')!.replaceChildren(
  ...FACTS.map((fact) => {
    const li = document.createElement('li');
    const source = document.createElement('a');
    source.className = 'source';
    source.href = fact.source.url;
    source.target = '_blank';
    source.rel = 'noopener';
    source.textContent = fact.source.title;
    li.append(fact.text, source);
    return li;
  }),
);
document.querySelector('#about-departures')!.replaceChildren(
  ...DEPARTURES.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }),
);
document.querySelector('#about-build')!.textContent =
  `Version ${build.commit}, built ${build.builtAt.slice(0, 10)}`;
// The player's other devices, if they have joined any.
const sharing = setUpSharing({
  storage,
  section: document.querySelector<HTMLElement>('#sync')!,
  choices: () => choices,
  received(next) {
    saveChoices({ ...choices, ...next }, storage);
    // Not mid-race: the rivals and the record belong to the difficulty it began with.
    if (startScreen.hidden || starting) return;
    if (next.faction === choices.faction && next.difficulty === choices.difficulty) return;
    choices = { ...choices, ...next };
    hooks.choices = choices;
    showChoices();
    resetField();
  },
  reveal() {
    showAbout(true);
    document.querySelector('#sync')!.scrollIntoView();
  },
});
setUpYourData(document.querySelector<HTMLElement>('#your-data')!, {
  current: () => ({ bests: allBests(storage), choices }),
  add(saved) {
    keepFaster(storage, saved.bests);
    sharing.raced();
    choose(saved.choices);
  },
  shared: () => sharing.isOn(),
  async remove() {
    await sharing.leave();
    if (!storage) return;
    forgetBests(window.localStorage);
    forgetChoices(window.localStorage);
  },
});
document.querySelector('#about-button')!.addEventListener('click', () => {
  showAbout(true);
  aboutScreen.scrollTop = 0;
  // Focus Close (for keyboards) without scrolling down to it.
  document.querySelector<HTMLElement>('#about-close')!.focus({ preventScroll: true });
});
document.querySelector('#about-close')!.addEventListener('click', () => {
  showAbout(false);
});
window.addEventListener('keydown', (event) => {
  // Escape closes a question first, and then this.
  if (document.querySelector('dialog[open]')) return;
  if (event.code === 'Escape' && !aboutScreen.hidden) showAbout(false);
});

// Offline play, and new versions offered on the start screen (never mid-race).
const updateButton = document.querySelector<HTMLButtonElement>('#update')!;
const updates = setUpUpdates(config.pwa.offline && import.meta.env.PROD, (status) => {
  hooks.offline = status;
  updateButton.hidden = status !== 'update';
});
updateButton.addEventListener('click', () => updates.apply());

function showChoices(): void {
  soundToggle.ariaPressed = String(choices.sound);
  soundToggle.textContent = choices.sound ? 'Sound on' : 'Sound off';
  for (const b of factionButtons) b.ariaChecked = String(b.dataset.faction === choices.faction);
  for (const b of difficultyButtons) {
    b.ariaChecked = String(b.dataset.difficulty === choices.difficulty);
  }
}

function choose(next: Partial<Choices>): void {
  const raceChanged = next.faction !== undefined || next.difficulty !== undefined;
  choices = { ...choices, ...next };
  hooks.choices = choices;
  saveChoices(choices, storage);
  if (raceChanged) sharing.chose(choices);
  sound.setEnabled(choices.sound);
  showChoices();
  if (raceChanged) resetField();
}
soundToggle.addEventListener('click', () => choose({ sound: !choices.sound }));
for (const b of factionButtons) {
  b.addEventListener('click', () => {
    if (b.dataset.faction && isFactionId(b.dataset.faction)) choose({ faction: b.dataset.faction });
  });
}
for (const b of difficultyButtons) {
  b.addEventListener('click', () => {
    if (b.dataset.difficulty && isDifficulty(b.dataset.difficulty)) {
      choose({ difficulty: b.dataset.difficulty });
    }
  });
}
showChoices();

let starting = false;

/**
 * Handles the Race button or Enter. The race itself begins only once the
 * player has answered the motion permission prompt (on iOS), so the chariot
 * doesn't set off while the prompt is still on screen.
 */
function start(): void {
  if (starting) return;
  starting = true;
  startScreen.classList.add('waiting');
  // Ask for motion access first and synchronously, inside the tap: iOS only
  // prompts in response to a user gesture.
  const tiltReady = tilt.enable();
  sound.unlock();
  if (config.display.fullscreen) enterFullscreenLandscape();
  void tiltReady.then((status) => {
    console.debug('tilt steering %s', status);
    if (status === 'granted') tilt.calibrate();
    startScreen.hidden = true;
    startScreen.classList.remove('waiting');
    enterGates();
  });
}
document.querySelector('#race-button')!.addEventListener('click', start);
window.addEventListener('keydown', (event) => {
  const onChoice = (event.target as Element | null)?.closest?.('.choice');
  const aboutOpen = !document.querySelector<HTMLElement>('#about')!.hidden;
  if (!startScreen.hidden && !starting && event.code === 'Enter' && !onChoice && !aboutOpen) {
    event.preventDefault();
    start();
  }
});

const overlay = createOverlay(document.querySelector<HTMLElement>('#overlay')!, config.debug.overlay);
const overrides = applied.map(({ key, source }) => ({
  key,
  value: String(valueAt(config, key)),
  source,
}));
let gpu: string | undefined;
let lastOverlayUpdate = -Infinity;

const clock = createFixedClock();
const stats = createFrameStats();
let lastTime: number | undefined;
let rampedSteer = 0;
let shownCrashes = 0;
let lastLapAnnounced = false;

const crashFlash = document.querySelector<HTMLElement>('#crash-flash')!;
const hud = document.querySelector<HTMLElement>('#hud')!;
const hudLap = document.querySelector<HTMLElement>('#hud-lap')!;
const hudTime = document.querySelector<HTMLElement>('#hud-time')!;
const hudPlace = document.querySelector<HTMLElement>('#hud-place')!;
const finish = document.querySelector<HTMLElement>('#finish')!;
const palm = document.querySelector<SVGElement>('#palm')!;
const laps = config.race.laps;

function updateHud(): void {
  const lap = `Lap ${roman(currentLap(hooks.race, laps))} of ${roman(laps)}`;
  const place = current.length > 1 ? ordinal(placeOf(current, 0)) : '';
  const time = formatTime(hooks.race.elapsed);
  if (hudLap.textContent !== lap) hudLap.textContent = lap;
  if (hudPlace.textContent !== place) hudPlace.textContent = place;
  if (hudTime.textContent !== time) hudTime.textContent = time;
}

function showFinish(): void {
  const crashes = current[0]!.chariot.crashes;
  const place = placeOf(current, 0);
  const won = place === 1 && current.length > 1;
  const time = hooks.race.finishTime ?? 0;
  // A palm branch for the victor, as given to winning charioteers.
  palm.toggleAttribute('hidden', !won);
  sound.cheer(won);
  showFact(document.querySelector('#finish-fact')!);
  document.querySelector('#finish .title')!.textContent = won ? 'Victor!' : 'Finis';
  document.querySelector('#finish-time')!.textContent = formatTime(time);
  const placing = current.length > 1 ? `${ordinal(place)} of ${current.length} · ` : '';
  document.querySelector('#finish-detail')!.textContent =
    placing + (crashes === 0 ? 'No crashes' : crashes === 1 ? '1 crash' : `${crashes} crashes`);
  const record = recordTime(storage, laps, choices.difficulty, time);
  if (record.isBest) sharing.raced();
  document.querySelector('#finish-best')!.textContent = record.isBest
    ? record.previous === null
      ? 'First time on the board'
      : 'New best time!'
    : `Best ${formatTime(record.previous!)}`;
  hooks.lastResult = { place, time, isBest: record.isBest };
  standingsShown = '';
  updateStandings();
  hud.hidden = true;
  finish.hidden = false;
}

let standingsShown = '';

/** Lists every chariot in race order; rivals still racing show their lap. */
function updateStandings(): void {
  const rows = standings(current).map((i, k) => {
    const r = current[i]!;
    const when =
      r.race.finishTime === null
        ? `lap ${roman(currentLap(r.race, laps))}`
        : formatTime(r.race.finishTime);
    return { i, place: k + 1, faction: r.faction, when };
  });
  const key = JSON.stringify(rows);
  if (key === standingsShown) return;
  standingsShown = key;
  const list = document.querySelector('#standings')!;
  list.replaceChildren(
    ...rows.map(({ i, place, faction, when }) => {
      const li = document.createElement('li');
      li.className = i === 0 ? 'player' : '';
      li.dataset.faction = faction;
      const cells = [
        ordinal(place),
        '',
        FACTIONS[faction as FactionId].name + (i === 0 ? ' (you)' : ''),
        when,
      ];
      const classes = ['place', 'swatch', 'name', 'when'];
      for (const [k, text] of cells.entries()) {
        const span = document.createElement('span');
        span.className = classes[k]!;
        if (classes[k] === 'swatch') span.dataset.faction = faction;
        span.textContent = text;
        li.append(span);
      }
      return li;
    }),
  );
}

/** Puts every chariot back on the start line for another race. */
function raceAgain(): void {
  resetField();
  finish.hidden = true;
  if (tilt.status === 'granted') tilt.calibrate();
  enterGates();
}
document.querySelector('#again')!.addEventListener('click', raceAgain);

/** Back to the start screen, to choose a faction or difficulty. */
function backToMenu(): void {
  resetField();
  finish.hidden = true;
  setPaused(false);
  starting = false;
  startScreen.hidden = false;
  updates.check();
}

const pauseScreen = document.querySelector<HTMLElement>('#pause')!;
const pauseButton = document.querySelector<HTMLButtonElement>('#pause-button')!;
/** Whether the player has paused the race (as opposed to the rotate prompt). */
let pausedByPlayer = false;

/** Whether the race is held still, by the player or the rotate prompt. */
const halted = () => pausedByPlayer || hooks.paused;

/** Whether there is a race going on that could be paused. */
const pausable = () => phase !== 'menu' && finish.hidden === true;

function setPaused(paused: boolean): void {
  pausedByPlayer = paused && pausable();
  hooks.pausedByPlayer = pausedByPlayer;
  pauseScreen.hidden = !pausedByPlayer;
}

function pause(): void {
  if (pausable()) setPaused(true);
}

function resume(): void {
  setPaused(false);
  // The player may be holding the phone differently after a break.
  if (tilt.status === 'granted') tilt.calibrate();
}

/** Abandons the race and starts it again from the starting gates. */
function restart(): void {
  setPaused(false);
  raceAgain();
}

pauseButton.addEventListener('click', pause);
document.querySelector('#resume')!.addEventListener('click', resume);
document.querySelector('#restart')!.addEventListener('click', restart);
document.querySelector('#pause-menu')!.addEventListener('click', backToMenu);
window.addEventListener('keydown', (event) => {
  if (event.code !== 'Escape' && event.code !== 'KeyP') return;
  if (pausedByPlayer) resume();
  else pause();
});
// Leaving the app (switching away, locking the phone) pauses the race.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') pause();
});
document.querySelector('#menu')!.addEventListener('click', backToMenu);
window.addEventListener('keydown', (event) => {
  if (!finish.hidden && (event.code === 'Enter' || event.code === 'Space')) {
    event.preventDefault();
    raceAgain();
  }
});

/** Flashes the screen red, and buzzes phones that support it (not iPhones). */
function showCrash(): void {
  crashFlash.classList.remove('flash');
  void crashFlash.offsetWidth; // Restart the animation.
  crashFlash.classList.add('flash');
  navigator.vibrate?.(150);
  sound.crash();
}

function describeTilt(): string {
  const angle = tilt.angle === null ? '-' : `${tilt.angle.toFixed(1)}°`;
  const neutral = tilt.neutral === null ? '-' : `${tilt.neutral.toFixed(1)}°`;
  return `${tilt.status}, angle ${angle}, neutral ${neutral}`;
}

function snapshot(): OverlaySnapshot {
  gpu ??= describeGpu(stage.renderer.getContext());
  const info = stage.renderer.info.render;
  return {
    build,
    fps: stats.fps,
    worstFrameMs: stats.worstFrameMs,
    drawCalls: info.calls,
    triangles: info.triangles,
    progress: hooks.state.progress,
    lap: hooks.race.lapsDone,
    laps: config.race.laps,
    lane: hooks.state.lane,
    speed: hooks.state.speed,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    devicePixelRatio: window.devicePixelRatio,
    renderPixelRatio: stage.renderer.getPixelRatio(),
    gpu,
    extra: [
      ['crashes', String(hooks.state.crashes)],
      ['input', `${hooks.input.source} ${hooks.input.steer.toFixed(2)}`],
      ['tilt', describeTilt()],
      ['canvas', `${canvas.clientWidth}×${canvas.clientHeight}`],
      ['screen', `${screen.width}×${screen.height}`],
      ['insets', safeAreaInsets().join(' ')],
      ['mode', displayMode()],
      ['offline', hooks.offline],
    ],
    overrides,
  };
}

// Everything is declared: put the field on the start line and begin drawing.
resetField();

stage.renderer.setAnimationLoop((now) => {
  const elapsed = lastTime === undefined ? 0 : (now - lastTime) / 1000;
  lastTime = now;
  const steps = clock.tick(elapsed);

  const raw = chooseSteer({
    keyboard: keyboard.read(),
    touch: pointer.read(),
    tilt: tilt.read(),
  });
  // Keys and screen halves are on/off, so ease them in; tilt is proportional.
  const digital = raw.source === 'keyboard' || raw.source === 'touch';
  rampedSteer = rampSteer(
    rampedSteer,
    digital ? raw.steer : 0,
    Math.min(elapsed, 0.1),
    config.steering.ramp_up,
    config.steering.ramp_down,
  );
  hooks.input = digital ? { steer: rampedSteer, source: raw.source } : raw;
  if (phase !== 'menu' && !halted()) {
    sincePhase += clock.step * steps;
    if (phase === 'gates' && sincePhase >= config.race.gate_seconds) dropMappa();
  }
  if (phase === 'racing') {
    gates.open(sincePhase);
    // Once the field is well clear, the gates are no longer needed.
    if (sincePhase > 8) gates.group.visible = false;
  }
  if (phase === 'racing' && !halted()) {
    for (let i = 0; i < steps; i++) {
      const racing = current[0]!.race.phase === 'racing';
      previous = current;
      const next = stepField({ racers: current, wrecks }, hooks.input.steer, clock.step, fieldSetup);
      current = next.racers;
      wrecks = next.wrecks;
      hooks.wrecks = wrecks;
      hooks.race = current[0]!.race;
      if (racing && hooks.race.phase === 'finished') showFinish();
      if (racing && laps > 1 && hooks.race.lapsDone === laps - 1 && !lastLapAnnounced) {
        lastLapAnnounced = true;
        announce('Ultimum spatium', 'Last lap');
      }
    }
  } else {
    // Hold still: with nothing advancing, don't blend between old steps.
    previous = current;
  }

  const player = current[0]!.chariot;
  if (player.crashes !== shownCrashes) {
    shownCrashes = player.crashes;
    showCrash();
  }

  hooks.state = interpolateChariot(previous[0]!.chariot, player, clock.alpha);
  const frameSeconds = Math.min(elapsed, 0.1);
  const running = phase === 'racing' && !halted();
  pauseButton.hidden = !pausable() || pausedByPlayer;
  sound.update(
    running ? hooks.state.speed : 0,
    chariot.cruiseSpeed,
    running && curvature(stage.track, hooks.state.progress, hooks.state.lane) > 0,
    frameSeconds,
  );
  hooks.sound = sound.state;
  for (let i = 0; i < current.length; i++) {
    const shown = i === 0 ? hooks.state : interpolateChariot(previous[i]!.chariot, current[i]!.chariot, clock.alpha);
    gaits[i] = advanceGait(gaits[i]!, halted() ? 0 : shown.speed, frameSeconds);
    models!.place(i, shown, gaits[i]!, i === 0);
  }
  updateMarkers();
  if (!finish.hidden) updateStandings();
  wreckage.update(wrecks, colourOfRacer);
  // The eggs and dolphins count the leader's laps.
  const leaderLaps = Math.max(...current.map((r) => r.race.lapsDone));
  if (leaderLaps !== hooks.lapsCounted) {
    hooks.lapsCounted = leaderLaps;
    lapCounters.show(leaderLaps, config.race.laps);
  }
  hooks.field = current.map((r, i) => ({
    faction: r.faction,
    progress: r.chariot.progress,
    lane: r.chariot.lane,
    place: placeOf(current, i),
    crashes: r.chariot.crashes,
  }));
  if (!hud.hidden) updateHud();
  stage.placeCamera(hooks.state);
  stage.resize();
  stage.render();
  hooks.drawCalls = stage.renderer.info.render.calls;
  hooks.frames += 1;
  if (hooks.frames === 1) document.documentElement.dataset.ready = 'true';

  stats.frame(now);
  if (config.debug.show_fps) {
    fps.textContent = `${Math.round(stats.fps)} fps · ${hooks.drawCalls} calls`;
  }
  if (overlay.visible && now - lastOverlayUpdate >= OVERLAY_REFRESH_MS) {
    overlay.update(snapshot());
    lastOverlayUpdate = now;
  }
});
