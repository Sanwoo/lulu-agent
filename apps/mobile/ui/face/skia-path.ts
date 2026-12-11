import { Skia, type SkMatrix, type SkPath, type SkRect, type SkRRect } from "@shopify/react-native-skia";

interface PathCommands {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadTo(x1: number, y1: number, x2: number, y2: number): void;
  cubicTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void;
  arcToOval(oval: SkRect, start: number, sweep: number, forceMoveTo: boolean): void;
  addRect(rect: SkRect): void;
  addRRect(rrect: SkRRect, clockwise?: boolean): void;
  addPath(path: SkPath, matrix?: SkMatrix, extend?: boolean): void;
  close(): void;
  reset(): void;
}

/** Skia 1 edits SkPath directly. Skia 2 records commands in SkPathBuilder. */
export function createSkiaPath(): { commands: PathCommands; snapshot: () => SkPath } {
  const api = Skia as typeof Skia & { PathBuilder?: { Make(): PathCommands & { build(): SkPath } } };
  if (api.PathBuilder) {
    const commands = api.PathBuilder.Make();
    return { commands, snapshot: () => commands.build() };
  }
  const commands = Skia.Path.Make() as SkPath & PathCommands;
  return { commands, snapshot: () => commands.copy() };
}
