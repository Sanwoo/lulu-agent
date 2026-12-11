import {
  BlendMode,
  ClipOp,
  PaintStyle,
  Skia,
  StrokeCap,
  StrokeJoin,
  TileMode,
  type SkCanvas,
  type SkPoint,
} from "@shopify/react-native-skia";
import type { FaceCanvas, FaceGradient } from "./face-drawing";
import { createSkiaPath } from "./skia-path";

const degrees = 180 / Math.PI;
const fullTurn = 2 * Math.PI;
const caps = { butt: StrokeCap.Butt, round: StrokeCap.Round, square: StrokeCap.Square };
const joins = { miter: StrokeJoin.Miter, round: StrokeJoin.Round, bevel: StrokeJoin.Bevel };

class LinearGradient implements FaceGradient {
  private readonly stops: Array<{ offset: number; color: string }> = [];

  constructor(
    private readonly from: SkPoint,
    private readonly to: SkPoint,
  ) {}

  addColorStop(offset: number, color: string) {
    this.stops.push({ offset, color });
  }

  shader() {
    const stops = this.stops.slice().sort((a, b) => a.offset - b.offset);
    const colors = stops.map(stop => Skia.Color(stop.color));
    const positions = stops.map(stop => stop.offset);
    return Skia.Shader.MakeLinearGradient(this.from, this.to, colors, positions, TileMode.Clamp);
  }
}

class RadialGradient implements FaceGradient {
  private readonly stops: Array<{ offset: number; color: string }> = [];

  constructor(
    private readonly from: SkPoint,
    private readonly fromRadius: number,
    private readonly to: SkPoint,
    private readonly toRadius: number,
  ) {}

  addColorStop(offset: number, color: string) {
    this.stops.push({ offset, color });
  }

  shader() {
    const stops = this.stops.slice().sort((a, b) => a.offset - b.offset);
    const colors = stops.map(stop => Skia.Color(stop.color));
    const positions = stops.map(stop => stop.offset);
    if (this.fromRadius === 0 && this.from.x === this.to.x && this.from.y === this.to.y) {
      return Skia.Shader.MakeRadialGradient(this.to, this.toRadius, colors, positions, TileMode.Clamp);
    }
    return Skia.Shader.MakeTwoPointConicalGradient(
      this.from, this.fromRadius, this.to, this.toRadius, colors, positions, TileMode.Clamp,
    );
  }
}

type Gradient = RadialGradient | LinearGradient;

type PaintState = {
  fillStyle: string | Gradient;
  strokeStyle: string | Gradient;
  lineWidth: number;
  lineCap: keyof typeof caps;
  lineJoin: keyof typeof joins;
  globalAlpha: number;
};

/** Maps the existing immediate-mode face renderer onto a Skia picture. */
export class SkiaFaceCanvas implements FaceCanvas {
  fillStyle: PaintState["fillStyle"] = "black";
  strokeStyle: PaintState["strokeStyle"] = "black";
  lineWidth = 1;
  lineCap: PaintState["lineCap"] = "butt";
  lineJoin: PaintState["lineJoin"] = "miter";
  globalAlpha = 1;
  private readonly stack: PaintState[] = [];
  private readonly path = createSkiaPath();
  private readonly paint = Skia.Paint();

  constructor(private readonly canvas: SkCanvas) {
    this.paint.setAntiAlias(true);
  }

  save() {
    this.stack.push({
      fillStyle: this.fillStyle, strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth, lineCap: this.lineCap, lineJoin: this.lineJoin,
      globalAlpha: this.globalAlpha,
    });
    this.canvas.save();
  }

  restore() {
    const state = this.stack.pop();
    if (!state) return;
    Object.assign(this, state);
    this.canvas.restore();
  }

  beginPath() { this.path.commands.reset(); }
  closePath() { this.path.commands.close(); }
  moveTo(x: number, y: number) { this.path.commands.moveTo(x, y); }
  lineTo(x: number, y: number) { this.path.commands.lineTo(x, y); }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) { this.path.commands.quadTo(cx, cy, x, y); }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    this.path.commands.cubicTo(x1, y1, x2, y2, x, y);
  }
  rect(x: number, y: number, width: number, height: number) {
    this.path.commands.addRect(Skia.XYWHRect(x, y, width, height));
  }
  roundRect(x: number, y: number, width: number, height: number, radius: number) {
    this.path.commands.addRRect(Skia.RRectXY(Skia.XYWHRect(x, y, width, height), radius, radius));
  }

  arc(x: number, y: number, radius: number, start: number, end: number, counterclockwise = false) {
    this.ellipse(x, y, radius, radius, 0, start, end, counterclockwise);
  }

  ellipse(x: number, y: number, rx: number, ry: number, rotation: number,
    start: number, end: number, counterclockwise = false) {
    const turn = end - start;
    const length = counterclockwise ? -turn : turn;
    const span = length >= fullTurn ? fullTurn : ((length % fullTurn) + fullTurn) % fullTurn;
    const sweep = span * degrees * (counterclockwise ? -1 : 1);
    const oval = Skia.XYWHRect(x - rx, y - ry, rx * 2, ry * 2);
    const path = rotation === 0 ? this.path : createSkiaPath();
    if (span === fullTurn) {
      path.commands.arcToOval(oval, start * degrees, sweep / 2, false);
      path.commands.arcToOval(oval, start * degrees + sweep / 2, sweep / 2, false);
    } else if (span > 0) {
      path.commands.arcToOval(oval, start * degrees, sweep, false);
    }
    if (rotation !== 0) {
      const transform = Skia.Matrix();
      transform.translate(x, y).rotate(rotation).translate(-x, -y);
      this.path.commands.addPath(path.snapshot(), transform, true);
    }
  }

  translate(x: number, y: number) { this.canvas.translate(x, y); }
  scale(x: number, y: number) { this.canvas.scale(x, y); }
  rotate(angle: number) { this.canvas.rotate(angle * degrees, 0, 0); }
  clip() { this.canvas.clipPath(this.path.snapshot(), ClipOp.Intersect, true); }

  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
    return new RadialGradient(Skia.Point(x0, y0), r0, Skia.Point(x1, y1), r1);
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
    return new LinearGradient(Skia.Point(x0, y0), Skia.Point(x1, y1));
  }

  fillRect(x: number, y: number, width: number, height: number) {
    this.canvas.drawRect(Skia.XYWHRect(x, y, width, height), this.usePaint(PaintStyle.Fill));
  }
  clearRect(x: number, y: number, width: number, height: number) {
    const paint = Skia.Paint();
    paint.setBlendMode(BlendMode.Clear);
    this.canvas.drawRect(Skia.XYWHRect(x, y, width, height), paint);
  }
  fill() { this.canvas.drawPath(this.path.snapshot(), this.usePaint(PaintStyle.Fill)); }
  stroke() { this.canvas.drawPath(this.path.snapshot(), this.usePaint(PaintStyle.Stroke)); }

  private usePaint(style: PaintStyle) {
    const paint = this.paint;
    const fill = style === PaintStyle.Fill;
    const color = fill ? this.fillStyle : this.strokeStyle;
    paint.setStyle(style);
    if (typeof color === "string") {
      paint.setShader(null);
      const rgba = Skia.Color(color);
      rgba[3] *= this.globalAlpha;
      paint.setColor(rgba);
    } else {
      paint.setShader(color.shader());
      paint.setAlphaf(this.globalAlpha);
    }
    if (!fill) {
      paint.setStrokeWidth(this.lineWidth);
      paint.setStrokeCap(caps[this.lineCap]);
      paint.setStrokeJoin(joins[this.lineJoin]);
    }
    return paint;
  }
}
