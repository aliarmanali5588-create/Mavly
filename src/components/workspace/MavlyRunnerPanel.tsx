import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

const BEST_SCORE_STORAGE_KEY = 'mavly-runner-best-score';
const CANVAS_HEIGHT = 112;
const GROUND_OFFSET_BOTTOM = 18;
const BOT_X = 44;
const BOT_WIDTH = 24;
const BOT_HEIGHT = 28;
const GRAVITY = 1480; // px/s^2
const JUMP_VELOCITY = -402; // px/s -> ~54px jump apex
const BASE_SPEED = 215; // px/s
const MAX_SPEED = 385; // px/s
const JUMP_BUFFER_MS = 110;
const GAME_OVER_COOLDOWN_MS = 220;

type GamePhase = 'READY' | 'PLAYING' | 'PAUSED' | 'GAME_OVER';
type ObstacleKind = 'pylon' | 'twin' | 'spire' | 'drone';

interface Obstacle {
  x: number;
  width: number;
  height: number;
  yOffset: number; // height above ground
  kind: ObstacleKind;
  passed: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

interface Star {
  x: number;
  y: number;
  size: number;
  alpha: number;
}

interface SkylineBlock {
  x: number;
  width: number;
  height: number;
}

interface RunnerSim {
  phase: GamePhase;
  width: number;
  height: number;
  groundY: number;
  botY: number; // 0 = grounded, negative = airborne height above ground
  botVy: number;
  scaleX: number;
  scaleY: number;
  runPhase: number;
  blinkTimer: number;
  isBlinking: boolean;
  speed: number;
  distance: number;
  score: number;
  groundOffset: number;
  nextSpawnDist: number;
  jumpBufferedUntil: number;
  gameOverAt: number;
  obstacles: Obstacle[];
  particles: Particle[];
  stars: Star[];
  skyline: SkylineBlock[];
}

function readBestScore(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeBestScore(score: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BEST_SCORE_STORAGE_KEY, String(Math.floor(score)));
  } catch {
    // Ignore storage write errors in restricted contexts
  }
}

function formatScore(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(4, '0');
}

interface RunnerPalette {
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  star: string;
  skyline: string;
  skylineCap: string;
  ground: string;
  groundLine: string;
  tick: string;
  obstacle: string;
  obstacleSpire: string;
  obstacleHighlight: string;
  obstacleDetail: string;
  obstacleEdge: string;
  botLeg: string;
  botOutline: string;
  botChassis: string;
  botChassisHi: string;
  botArm: string;
  botVisor: string;
  botEye: string;
  botEyeGlint: string;
  botBlink: string;
  botAntenna: string;
  botAntennaTip: string;
  botOver: string;
  shadow: string;
  dustLand: string;
  dustJump: string;
}

function readRunnerPalette(): RunnerPalette {
  const fallback: RunnerPalette = {
    skyTop: '#131714',
    skyMid: '#19201B',
    skyBottom: '#121613',
    star: 'rgba(222, 229, 221, 0.9)',
    skyline: '#1E2620',
    skylineCap: 'rgba(154, 175, 155, 0.08)',
    ground: '#111512',
    groundLine: 'rgba(154, 175, 155, 0.36)',
    tick: 'rgba(154, 175, 155, 0.22)',
    obstacle: '#D98A68',
    obstacleSpire: '#DF906E',
    obstacleHighlight: '#F5C7B3',
    obstacleDetail: '#181C19',
    obstacleEdge: 'rgba(250, 250, 248, 0.25)',
    botLeg: '#7F9480',
    botOutline: '#9AAF9B',
    botChassis: '#2B352D',
    botChassisHi: 'rgba(250, 250, 248, 0.14)',
    botArm: '#576A5A',
    botVisor: '#111512',
    botEye: '#A8BEA9',
    botEyeGlint: '#FAFAF8',
    botBlink: '#9AAF9B',
    botAntenna: '#9AAF9B',
    botAntennaTip: '#DEE5DD',
    botOver: '#E59876',
    shadow: 'rgba(0, 0, 0, 0.42)',
    dustLand: '#9AAF9B',
    dustJump: '#DEE5DD',
  };
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallback;
  }
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallbackValue: string): string => {
    const value = styles.getPropertyValue(name).trim();
    return value || fallbackValue;
  };
  return {
    skyTop: read('--runner-sky-top', fallback.skyTop),
    skyMid: read('--runner-sky-mid', fallback.skyMid),
    skyBottom: read('--runner-sky-bottom', fallback.skyBottom),
    star: read('--runner-star', fallback.star),
    skyline: read('--runner-skyline', fallback.skyline),
    skylineCap: read('--runner-skyline-cap', fallback.skylineCap),
    ground: read('--runner-ground', fallback.ground),
    groundLine: read('--runner-ground-line', fallback.groundLine),
    tick: read('--runner-tick', fallback.tick),
    obstacle: read('--runner-obstacle', fallback.obstacle),
    obstacleSpire: read('--runner-obstacle-spire', fallback.obstacleSpire),
    obstacleHighlight: read('--runner-obstacle-highlight', fallback.obstacleHighlight),
    obstacleDetail: read('--runner-obstacle-detail', fallback.obstacleDetail),
    obstacleEdge: read('--runner-obstacle-edge', fallback.obstacleEdge),
    botLeg: read('--runner-bot-leg', fallback.botLeg),
    botOutline: read('--runner-bot-outline', fallback.botOutline),
    botChassis: read('--runner-bot-chassis', fallback.botChassis),
    botChassisHi: read('--runner-bot-chassis-hi', fallback.botChassisHi),
    botArm: read('--runner-bot-arm', fallback.botArm),
    botVisor: read('--runner-bot-visor', fallback.botVisor),
    botEye: read('--runner-bot-eye', fallback.botEye),
    botEyeGlint: read('--runner-bot-eye-glint', fallback.botEyeGlint),
    botBlink: read('--runner-bot-blink', fallback.botBlink),
    botAntenna: read('--runner-bot-antenna', fallback.botAntenna),
    botAntennaTip: read('--runner-bot-antenna-tip', fallback.botAntennaTip),
    botOver: read('--runner-bot-over', fallback.botOver),
    shadow: read('--runner-shadow', fallback.shadow),
    dustLand: read('--runner-dust-land', fallback.dustLand),
    dustJump: read('--runner-dust-jump', fallback.dustJump),
  };
}

function withAlpha(color: string, alpha: number): string {
  // Convert #RGB / #RRGGBB hex colors to rgba(); pass through anything else.
  const hex = color.trim();
  if (hex.startsWith('#')) {
    let r = 0;
    let g = 0;
    let b = 0;
    if (hex.length === 4) {
      r = Number.parseInt(hex[1] + hex[1], 16);
      g = Number.parseInt(hex[2] + hex[2], 16);
      b = Number.parseInt(hex[3] + hex[3], 16);
    } else if (hex.length === 7) {
      r = Number.parseInt(hex.slice(1, 3), 16);
      g = Number.parseInt(hex.slice(3, 5), 16);
      b = Number.parseInt(hex.slice(5, 7), 16);
    } else {
      return color;
    }
    if (
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b)
    ) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return color;
  }
  if (hex.startsWith('rgb(')) {
    return hex.replace(/^rgb\(/, 'rgba(').replace(/\)$/, `, ${alpha})`);
  }
  return color;
}

function createInitialStars(width: number, groundY: number): Star[] {
  const count = Math.max(10, Math.floor(width / 28));
  const stars: Star[] = [];
  for (let i = 0; i < count; i += 1) {
    stars.push({
      x: ((i * 73 + 19) % Math.max(120, width)),
      y: 10 + ((i * 37 + 7) % Math.max(24, groundY - 36)),
      size: i % 3 === 0 ? 1.5 : 1,
      alpha: 0.14 + ((i % 4) * 0.06),
    });
  }
  return stars;
}

function createInitialSkyline(width: number): SkylineBlock[] {
  const blocks: SkylineBlock[] = [];
  let cursor = 0;
  let idx = 0;
  const target = Math.max(360, width + 140);
  while (cursor < target) {
    const w = 18 + ((idx * 17) % 24);
    const h = 14 + ((idx * 23) % 26);
    blocks.push({ x: cursor, width: w, height: h });
    cursor += w + 10 + ((idx * 13) % 18);
    idx += 1;
  }
  return blocks;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export const MavlyRunnerPanel: React.FC<{ onClose?: () => void }> = ({
  onClose,
}) => {
  const shouldReduceMotion = Boolean(useReducedMotion());
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(shouldReduceMotion);
  reducedMotionRef.current = shouldReduceMotion;

  const paletteRef = useRef<RunnerPalette>(readRunnerPalette());
  const dustLandRef = useRef<string>(paletteRef.current.dustLand);
  const dustJumpRef = useRef<string>(paletteRef.current.dustJump);
  const dustOverRef = useRef<string>(paletteRef.current.botOver);

  const [phase, setPhase] = useState<GamePhase>('READY');
  const [score, setScore] = useState(0);
  const [bestScore, setBestScore] = useState<number>(readBestScore);
  const [isNewBest, setIsNewBest] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  const bestScoreRef = useRef<number>(bestScore);
  bestScoreRef.current = bestScore;

  const simRef = useRef<RunnerSim>({
    phase: 'READY',
    width: 340,
    height: CANVAS_HEIGHT,
    groundY: CANVAS_HEIGHT - GROUND_OFFSET_BOTTOM,
    botY: 0,
    botVy: 0,
    scaleX: 1,
    scaleY: 1,
    runPhase: 0,
    blinkTimer: 2.2,
    isBlinking: false,
    speed: BASE_SPEED,
    distance: 0,
    score: 0,
    groundOffset: 0,
    nextSpawnDist: 170,
    jumpBufferedUntil: 0,
    gameOverAt: 0,
    obstacles: [],
    particles: [],
    stars: createInitialStars(340, CANVAS_HEIGHT - GROUND_OFFSET_BOTTOM),
    skyline: createInitialSkyline(340),
  });

  const emitDust = useCallback(
    (x: number, y: number, count: number, color: string) => {
      if (reducedMotionRef.current) return;
      const sim = simRef.current;
      for (let i = 0; i < count; i += 1) {
        const angle = -Math.PI * (0.2 + Math.random() * 0.65);
        const vel = 24 + Math.random() * 52;
        sim.particles.push({
          x: x + (Math.random() - 0.5) * 8,
          y: y - 1,
          vx: Math.cos(angle) * vel - sim.speed * 0.16,
          vy: Math.sin(angle) * vel,
          life: 0,
          maxLife: 0.28 + Math.random() * 0.18,
          size: 1.5 + Math.random() * 1.5,
          color,
        });
      }
    },
    []
  );

  const renderFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sim = simRef.current;
    const { width, height, groundY } = sim;
    if (width <= 0 || height <= 0) return;

    ctx.clearRect(0, 0, width, height);

    const palette = paletteRef.current;

    // 1. Atmosphere Gradient (theme-aware)
    const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
    skyGrad.addColorStop(0, palette.skyTop);
    skyGrad.addColorStop(0.78, palette.skyMid);
    skyGrad.addColorStop(1, palette.skyBottom);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, width, height);

    // 2. Distant Stars
    for (const star of sim.stars) {
      ctx.fillStyle = withAlpha(palette.star, star.alpha / 0.38);
      ctx.fillRect(Math.round(star.x), Math.round(star.y), star.size, star.size);
    }

    // 3. Architectural Parallax Skyline
    for (const block of sim.skyline) {
      const bx = Math.round(block.x);
      const by = groundY - block.height;
      ctx.fillStyle = palette.skyline;
      ctx.fillRect(bx, by, block.width, block.height);
      ctx.fillStyle = palette.skylineCap;
      ctx.fillRect(bx, by, block.width, 1.5);
    }

    // 4. Ground Track + Blueprint Scroll Ticks
    ctx.fillStyle = palette.ground;
    ctx.fillRect(0, groundY, width, height - groundY);

    ctx.strokeStyle = palette.groundLine;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, groundY + 0.5);
    ctx.lineTo(width, groundY + 0.5);
    ctx.stroke();

    const tickSpacing = 22;
    const startTick = -(sim.groundOffset % tickSpacing);
    ctx.fillStyle = palette.tick;
    for (let tx = startTick; tx < width; tx += tickSpacing) {
      ctx.fillRect(Math.round(tx), groundY + 6, 8, 1.5);
      ctx.fillRect(Math.round(tx + 11), groundY + 11, 3, 1.5);
    }

    // 5. Obstacles
    for (const obs of sim.obstacles) {
      const ox = Math.round(obs.x);
      const oy = Math.round(groundY - obs.height - obs.yOffset);

      if (obs.kind === 'twin') {
        const wEach = 11;
        for (let i = 0; i < 2; i += 1) {
          const px = ox + i * 16;
          drawRoundedRect(ctx, px, oy, wEach, obs.height, 2.5);
          ctx.fillStyle = palette.obstacle;
          ctx.fill();
          ctx.fillStyle = palette.obstacleHighlight;
          ctx.fillRect(px + 1.5, oy + 1.5, wEach - 3, 2);
          ctx.strokeStyle = palette.obstacleEdge;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      } else if (obs.kind === 'drone') {
        // Hovering security drone block
        drawRoundedRect(ctx, ox, oy, obs.width, obs.height, 4);
        ctx.fillStyle = palette.obstacle;
        ctx.fill();
        ctx.strokeStyle = palette.obstacleEdge;
        ctx.lineWidth = 1;
        ctx.stroke();
        // Drone visor stripe
        ctx.fillStyle = palette.obstacleDetail;
        ctx.fillRect(ox + 4, oy + 4, obs.width - 8, 4);
        ctx.fillStyle = palette.obstacleHighlight;
        ctx.fillRect(ox + 6, oy + 5, 4, 2);
      } else {
        // 'pylon' or 'spire'
        drawRoundedRect(ctx, ox, oy, obs.width, obs.height, 3);
        ctx.fillStyle = palette.obstacleSpire;
        ctx.fill();
        ctx.fillStyle = palette.obstacleHighlight;
        ctx.fillRect(ox + 2, oy + 2, obs.width - 4, 2.5);
        ctx.fillStyle = palette.obstacleDetail;
        ctx.fillRect(ox + 3, oy + 8, obs.width - 6, 3);
        if (obs.kind === 'spire') {
          ctx.fillRect(ox + 3, oy + 15, obs.width - 6, 3);
        }
        ctx.strokeStyle = palette.obstacleEdge;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // 6. Dust / Thruster Particles
    for (const p of sim.particles) {
      const alpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.globalAlpha = alpha * 0.85;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
    }
    ctx.globalAlpha = 1;

    // 7. Ground Contact Shadow under Mavly Bot
    const airborneRatio = Math.min(1, Math.abs(sim.botY) / 56);
    const shadowWidth = Math.max(10, (BOT_WIDTH - 4) * (1 - airborneRatio * 0.45));
    ctx.fillStyle = palette.shadow;
    ctx.beginPath();
    ctx.ellipse(
      BOT_X + BOT_WIDTH / 2,
      groundY + 1,
      shadowWidth / 2,
      2.2,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // 8. Mavly Robot Mascot
    const grounded = sim.botY >= 0;
    const bob =
      sim.phase === 'PLAYING' && grounded
        ? Math.abs(Math.sin(sim.runPhase)) * 1.4
        : 0;
    const tilt = grounded
      ? 0
      : Math.max(-0.12, Math.min(0.1, sim.botVy * 0.00024));

    const anchorX = BOT_X + BOT_WIDTH / 2;
    const anchorY = groundY + sim.botY - bob;

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.rotate(tilt);
    ctx.scale(sim.scaleX, sim.scaleY);

    const bx = -BOT_WIDTH / 2;
    const by = -BOT_HEIGHT;

    // Legs (animated run cycle or airborne tuck)
    const stride = grounded ? Math.sin(sim.runPhase) * 3.8 : -2;
    const legLiftL = grounded ? Math.max(0, -Math.cos(sim.runPhase) * 2.5) : 3;
    const legLiftR = grounded ? Math.max(0, Math.cos(sim.runPhase) * 2.5) : 1.5;

    ctx.fillStyle = palette.botLeg;
    // Back leg
    drawRoundedRect(ctx, bx + 5 + stride * 0.5, -6 - legLiftL, 4.5, 6, 1.8);
    ctx.fill();
    // Front leg
    drawRoundedRect(ctx, bx + 13 - stride * 0.5, -6 - legLiftR, 4.5, 6, 1.8);
    ctx.fill();

    // Antenna
    const antennaSway = grounded ? Math.sin(sim.runPhase * 0.5) * 0.8 : -1.2;
    ctx.strokeStyle = palette.botAntenna;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, by + 2);
    ctx.lineTo(antennaSway, by - 4);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(antennaSway, by - 5, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = sim.phase === 'GAME_OVER' ? palette.botOver : palette.botAntennaTip;
    ctx.fill();

    // Main Chassis
    drawRoundedRect(ctx, bx, by + 2, BOT_WIDTH, BOT_HEIGHT - 7, 6);
    ctx.fillStyle = palette.botChassis;
    ctx.fill();
    ctx.strokeStyle = palette.botOutline;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Top Chassis Highlight
    ctx.fillStyle = palette.botChassisHi;
    ctx.fillRect(bx + 4, by + 3.2, BOT_WIDTH - 8, 1.4);

    // Recessed Dark Visor
    drawRoundedRect(ctx, bx + 4, by + 6, BOT_WIDTH - 7, 9, 3);
    ctx.fillStyle = palette.botVisor;
    ctx.fill();

    // Expressive Digital Eyes
    if (sim.phase === 'GAME_OVER') {
      ctx.strokeStyle = palette.botOver;
      ctx.lineWidth = 1.4;
      // Left X
      ctx.beginPath();
      ctx.moveTo(bx + 7.5, by + 8.5);
      ctx.lineTo(bx + 10.5, by + 11.5);
      ctx.moveTo(bx + 10.5, by + 8.5);
      ctx.lineTo(bx + 7.5, by + 11.5);
      // Right X
      ctx.moveTo(bx + 14.5, by + 8.5);
      ctx.lineTo(bx + 17.5, by + 11.5);
      ctx.moveTo(bx + 17.5, by + 8.5);
      ctx.lineTo(bx + 14.5, by + 11.5);
      ctx.stroke();
    } else if (sim.isBlinking) {
      ctx.fillStyle = palette.botBlink;
      ctx.fillRect(bx + 7.5, by + 10, 3.5, 1.3);
      ctx.fillRect(bx + 14.5, by + 10, 3.5, 1.3);
    } else {
      const eyeHeight = grounded ? 3.4 : 4.2;
      const eyeY = grounded ? by + 8.8 : by + 8.3;
      ctx.fillStyle = palette.botEye;
      drawRoundedRect(ctx, bx + 7.5, eyeY, 3.4, eyeHeight, 1.2);
      ctx.fill();
      drawRoundedRect(ctx, bx + 14.6, eyeY, 3.4, eyeHeight, 1.2);
      ctx.fill();
      ctx.fillStyle = palette.botEyeGlint;
      ctx.fillRect(bx + 8.4, eyeY + 0.7, 1.3, 1.3);
      ctx.fillRect(bx + 15.5, eyeY + 0.7, 1.3, 1.3);
    }

    // Subtle Side Arm
    const armAngle = grounded ? Math.sin(sim.runPhase + Math.PI) * 0.25 : -0.45;
    ctx.save();
    ctx.translate(bx + 3, by + 16);
    ctx.rotate(armAngle);
    drawRoundedRect(ctx, -2, 0, 4, 6.5, 1.8);
    ctx.fillStyle = palette.botArm;
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stepAndSchedule = useCallback(
    (now: number) => {
      const sim = simRef.current;
      if (sim.phase !== 'PLAYING') {
        rafRef.current = null;
        return;
      }

      const rawDt = lastFrameRef.current ? (now - lastFrameRef.current) / 1000 : 0;
      lastFrameRef.current = now;
      const dt = Math.min(0.05, Math.max(0, rawDt));

      // Speed & Distance Progression
      sim.speed = Math.min(MAX_SPEED, BASE_SPEED + sim.score * 0.42);
      const dx = sim.speed * dt;
      sim.distance += dx;
      sim.groundOffset += dx;

      // Score progression (~12 pts/sec at base speed)
      const nextScore = Math.floor(sim.distance / 18);
      if (nextScore !== sim.score) {
        sim.score = nextScore;
        setScore(nextScore);
        if (nextScore > bestScoreRef.current) {
          bestScoreRef.current = nextScore;
          setBestScore(nextScore);
          setIsNewBest(true);
        }
      }

      // Background Parallax
      for (const star of sim.stars) {
        star.x -= dx * 0.1;
        if (star.x < -2) star.x = sim.width + 2;
      }

      for (const block of sim.skyline) {
        block.x -= dx * 0.3;
      }
      if (sim.skyline.length > 0 && sim.skyline[0].x + sim.skyline[0].width < -10) {
        const first = sim.skyline.shift()!;
        const tail = sim.skyline[sim.skyline.length - 1];
        first.x = (tail ? tail.x + tail.width : sim.width) + 12 + Math.random() * 18;
        sim.skyline.push(first);
      }

      // Bot Blink Animation
      sim.blinkTimer -= dt;
      if (sim.blinkTimer <= 0) {
        if (sim.isBlinking) {
          sim.isBlinking = false;
          sim.blinkTimer = 2.4 + Math.random() * 2.4;
        } else {
          sim.isBlinking = true;
          sim.blinkTimer = 0.11;
        }
      }

      // Bot Vertical Physics + Buffered Jump
      const wasGrounded = sim.botY >= 0;
      if (!wasGrounded || sim.botVy < 0) {
        sim.botVy += GRAVITY * dt;
        sim.botY += sim.botVy * dt;
        if (sim.botY >= 0) {
          sim.botY = 0;
          sim.botVy = 0;
          // Soft landing squash
          if (!reducedMotionRef.current) {
            sim.scaleX = 1.14;
            sim.scaleY = 0.86;
          }
          emitDust(BOT_X + BOT_WIDTH * 0.45, sim.groundY, 4, dustLandRef.current);

          if (sim.jumpBufferedUntil > now) {
            sim.jumpBufferedUntil = 0;
            sim.botVy = JUMP_VELOCITY;
            sim.botY = -0.5;
            if (!reducedMotionRef.current) {
              sim.scaleX = 0.9;
              sim.scaleY = 1.12;
            }
            emitDust(BOT_X + BOT_WIDTH * 0.45, sim.groundY, 5, dustJumpRef.current);
          }
        }
      } else {
        sim.runPhase += dx * 0.085;
      }

      // Spring-ease scale back toward 1.0
      const settle = 1 - Math.exp(-16 * dt);
      sim.scaleX += (1 - sim.scaleX) * settle;
      sim.scaleY += (1 - sim.scaleY) * settle;

      // Update Particles
      for (let i = sim.particles.length - 1; i >= 0; i -= 1) {
        const p = sim.particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          sim.particles.splice(i, 1);
        } else {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vy += 120 * dt;
        }
      }

      // Spawn & Move Obstacles
      sim.nextSpawnDist -= dx;
      if (sim.nextSpawnDist <= 0) {
        const allowDrone = sim.score >= 80;
        const roll = Math.random();
        let kind: ObstacleKind = 'pylon';
        if (allowDrone && roll > 0.78) {
          kind = 'drone';
        } else if (roll > 0.5) {
          kind = 'twin';
        } else if (roll > 0.25) {
          kind = 'spire';
        }

        const obstacle: Obstacle =
          kind === 'twin'
            ? {
                x: sim.width + 18,
                width: 27,
                height: 19,
                yOffset: 0,
                kind,
                passed: false,
              }
            : kind === 'spire'
              ? {
                  x: sim.width + 18,
                  width: 17,
                  height: 29,
                  yOffset: 0,
                  kind,
                  passed: false,
                }
              : kind === 'drone'
                ? {
                    x: sim.width + 18,
                    width: 22,
                    height: 13,
                    yOffset: 11,
                    kind,
                    passed: false,
                  }
                : {
                    x: sim.width + 18,
                    width: 15,
                    height: 22,
                    yOffset: 0,
                    kind,
                    passed: false,
                  };

        sim.obstacles.push(obstacle);
        const minGap = Math.max(135, sim.speed * 0.62);
        sim.nextSpawnDist = minGap + Math.random() * 115;
      }

      for (let i = sim.obstacles.length - 1; i >= 0; i -= 1) {
        const obs = sim.obstacles[i];
        obs.x -= dx;
        if (obs.x + obs.width < -20) {
          sim.obstacles.splice(i, 1);
        }
      }

      // Fair AABB Collision Detection (inset padding for near-miss fairness)
      const botLeft = BOT_X + 4;
      const botRight = BOT_X + BOT_WIDTH - 4;
      const botBottom = sim.groundY + sim.botY - 2;
      const botTop = sim.groundY + sim.botY - BOT_HEIGHT + 4;

      let crashed = false;
      for (const obs of sim.obstacles) {
        const obsLeft = obs.x + 3;
        const obsRight = obs.x + obs.width - 3;
        const obsBottom = sim.groundY - obs.yOffset - 1;
        const obsTop = sim.groundY - obs.yOffset - obs.height + 3;

        if (
          botRight > obsLeft &&
          botLeft < obsRight &&
          botBottom > obsTop &&
          botTop < obsBottom
        ) {
          crashed = true;
          break;
        }
      }

      if (crashed) {
        sim.phase = 'GAME_OVER';
        sim.gameOverAt = performance.now();
        emitDust(BOT_X + BOT_WIDTH / 2, sim.groundY + sim.botY - 12, 8, dustOverRef.current);
        writeBestScore(bestScoreRef.current);
        setPhase('GAME_OVER');
        renderFrame();
        rafRef.current = null;
        return;
      }

      renderFrame();
      rafRef.current = window.requestAnimationFrame(stepAndSchedule);
    },
    [emitDust, renderFrame]
  );

  const startLoop = useCallback(() => {
    stopLoop();
    lastFrameRef.current = performance.now();
    rafRef.current = window.requestAnimationFrame(stepAndSchedule);
  }, [stepAndSchedule, stopLoop]);

  const jump = useCallback(() => {
    const sim = simRef.current;
    if (sim.botY >= -1) {
      sim.botVy = JUMP_VELOCITY;
      sim.botY = -0.5;
      sim.jumpBufferedUntil = 0;
      if (!reducedMotionRef.current) {
        sim.scaleX = 0.9;
        sim.scaleY = 1.12;
      }
      emitDust(BOT_X + BOT_WIDTH * 0.45, sim.groundY, 5, dustJumpRef.current);
    } else {
      sim.jumpBufferedUntil = performance.now() + JUMP_BUFFER_MS;
    }
  }, [emitDust]);

  const beginRun = useCallback(
    (withOpeningJump: boolean) => {
      if (containerRef.current?.contains(document.activeElement)) {
        containerRef.current.focus({ preventScroll: true });
      }
      const sim = simRef.current;
      sim.phase = 'PLAYING';
      sim.botY = 0;
      sim.botVy = 0;
      sim.scaleX = 1;
      sim.scaleY = 1;
      sim.runPhase = 0;
      sim.speed = BASE_SPEED;
      sim.distance = 0;
      sim.score = 0;
      sim.nextSpawnDist = 190;
      sim.jumpBufferedUntil = 0;
      sim.obstacles = [];
      sim.particles = [];

      setScore(0);
      setIsNewBest(false);
      setPhase('PLAYING');

      if (withOpeningJump) {
        jump();
      }
      startLoop();
    },
    [jump, startLoop]
  );

  const resumeRun = useCallback(() => {
    const sim = simRef.current;
    if (sim.phase !== 'PAUSED') return;
    if (containerRef.current?.contains(document.activeElement)) {
      containerRef.current.focus({ preventScroll: true });
    }
    sim.phase = 'PLAYING';
    setPhase('PLAYING');
    startLoop();
  }, [startLoop]);

  const triggerGameAction = useCallback(() => {
    const sim = simRef.current;
    if (sim.phase === 'READY') {
      beginRun(true);
      return;
    }
    if (sim.phase === 'PAUSED') {
      resumeRun();
      return;
    }
    if (sim.phase === 'GAME_OVER') {
      if (performance.now() - sim.gameOverAt >= GAME_OVER_COOLDOWN_MS) {
        beginRun(true);
      }
      return;
    }
    jump();
  }, [beginRun, jump, resumeRun]);

  // Responsive HiDPI Canvas Sizing without stretching or layout shifts
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextPixelW = Math.round(rect.width * dpr);
      const nextPixelH = Math.round(rect.height * dpr);

      if (canvas.width !== nextPixelW || canvas.height !== nextPixelH) {
        canvas.width = nextPixelW;
        canvas.height = nextPixelH;
      }

      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      const sim = simRef.current;
      const widthChanged = Math.abs(sim.width - rect.width) > 2;
      sim.width = rect.width;
      sim.height = rect.height;
      sim.groundY = rect.height - GROUND_OFFSET_BOTTOM;
      if (widthChanged) {
        sim.stars = createInitialStars(rect.width, sim.groundY);
        sim.skyline = createInitialSkyline(rect.width);
      }
      renderFrame();
    };

    syncSize();
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => syncSize())
        : null;
    observer?.observe(canvas);

    return () => {
      observer?.disconnect();
    };
  }, [renderFrame]);

  // Keep the canvas palette in sync with the application theme; repaint
  // immediately so the game adapts while it is visible.
  useEffect(() => {
    const nextPalette = readRunnerPalette();
    paletteRef.current = nextPalette;
    dustLandRef.current = nextPalette.dustLand;
    dustJumpRef.current = nextPalette.dustJump;
    dustOverRef.current = nextPalette.botOver;
    renderFrame();
  }, [theme, renderFrame]);

  // Pause automatically when browser tab becomes inactive & clean up RAF on unmount
  useEffect(() => {
    const handleVisibilityChange = () => {
      const sim = simRef.current;
      if (document.visibilityState === 'hidden' && sim.phase === 'PLAYING') {
        stopLoop();
        sim.phase = 'PAUSED';
        setPhase('PAUSED');
        renderFrame();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopLoop();
    };
  }, [renderFrame, stopLoop]);

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'TEXTAREA' ||
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (e.code === 'Space' || e.key === ' ' || e.key === 'ArrowUp') {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      triggerGameAction();
    }
  };

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button')) {
      return;
    }
    containerRef.current?.focus({ preventScroll: true });
    triggerGameAction();
  };

  const handleClose = useCallback(() => {
    // Stop the game loop and release game resources; unmount cleanup in the
    // visibility effect also cancels any pending RAF and removes listeners.
    const sim = simRef.current;
    sim.phase = 'PAUSED';
    stopLoop();
    onClose?.();
  }, [onClose, stopLoop]);

  const primaryButtonClass =
    'inline-flex h-7 cursor-pointer items-center justify-center rounded-lg bg-[var(--color-accent)] px-3 text-[11.5px] font-semibold text-[var(--color-accent-contrast)] transition-colors duration-150 hover:bg-[var(--color-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-hover)]';

  return (
    <div className="shrink-0 px-3 pb-2.5 sm:px-3.5">
      <div
        ref={containerRef}
        role="application"
        aria-label="Mavly Runner mini-game. Press Space or tap to jump while focused."
        tabIndex={0}
        onKeyDown={handleContainerKeyDown}
        onFocus={() => setIsFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsFocused(false);
          }
        }}
        className={`overflow-hidden rounded-xl border bg-[var(--color-surface)] text-[var(--color-text-primary)] shadow-[var(--color-shadow-card)] transition-colors duration-150 focus:outline-none ${
          isFocused
            ? 'border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]/35'
            : 'border-[var(--color-border)]'
        }`}
      >
        {/* Compact Game Header */}
        <div className="flex h-8 items-center justify-between gap-2 border-b border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)]">
              Mavly Runner
            </span>
            <span className="hidden text-[10.5px] text-[var(--color-text-muted)] sm:inline whitespace-nowrap">
              · {isFocused ? 'Space to jump' : 'Tap or focus'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--color-text-muted)]">
            <span className="whitespace-nowrap">
              Score <span className="font-semibold text-[var(--color-text-primary)]">{formatScore(score)}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">
              Best <span className="font-semibold text-[var(--color-accent)]">{formatScore(bestScore)}</span>
            </span>
            {onClose && (
              <button
                type="button"
                aria-label="Close Mavly Runner"
                title="Close Mavly Runner"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleClose}
                className="-mr-1 ml-0.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--color-text-muted)] transition-colors duration-150 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              >
                <X size={13} strokeWidth={2.25} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Fixed-Height Canvas Playfield */}
        <div
          onPointerDown={handleViewportPointerDown}
          style={{ touchAction: 'manipulation' }}
          className="relative h-[112px] w-full cursor-pointer select-none overflow-hidden"
        >
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="block h-full w-full"
          />

          {phase === 'READY' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--color-banner-overlay)] px-4 text-center backdrop-blur-[1px]">
              <p className="text-[11.5px] font-medium text-[var(--color-text-secondary)]">
                Tap or focus and press Space to jump
              </p>
              <button
                type="button"
                onClick={() => {
                  containerRef.current?.focus({ preventScroll: true });
                  beginRun(false);
                }}
                className={primaryButtonClass}
              >
                Start Game
              </button>
            </div>
          )}

          {phase === 'PAUSED' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--color-banner-overlay)] px-4 text-center backdrop-blur-[1.5px]">
              <p className="text-[11.5px] font-medium text-[var(--color-text-primary)]">
                Paused · Tab inactive
              </p>
              <button
                type="button"
                onClick={() => {
                  containerRef.current?.focus({ preventScroll: true });
                  resumeRun();
                }}
                className={primaryButtonClass}
              >
                Resume
              </button>
            </div>
          )}

          {phase === 'GAME_OVER' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--color-banner-overlay)] px-4 text-center backdrop-blur-[1.5px]">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--color-text-primary)]">
                <span>Game Over</span>
                {isNewBest && (
                  <>
                    <span aria-hidden="true" className="text-[var(--color-text-muted)]">·</span>
                    <span className="text-[var(--color-accent)]">New Best</span>
                  </>
                )}
              </div>
              <p className="font-mono text-[11px] tabular-nums text-[var(--color-text-secondary)]">
                Score {formatScore(score)} · Best {formatScore(bestScore)}
              </p>
              <button
                type="button"
                onClick={() => {
                  containerRef.current?.focus({ preventScroll: true });
                  beginRun(false);
                }}
                className={`mt-0.5 ${primaryButtonClass}`}
              >
                Play Again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
