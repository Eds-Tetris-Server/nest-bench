// The part of clipper-lib (Clipper 6.4.2 by Angus Johnson, JavaScript by Timo, Boost licence) nest-bench uses.
declare module "clipper-lib" {
  export interface IntPoint { X: number; Y: number }
  export type Path = IntPoint[];
  export class Clipper {
    AddPaths(paths: Path[], type: number, closed: boolean): boolean;
    Execute(clip: number, solution: Path[], subjectFill: number, clipFill: number): boolean;
    static Area(path: Path): number;
    static CleanPolygons(paths: Path[], distance: number): Path[];
  }
  export const PolyType: { ptSubject: number; ptClip: number };
  export const ClipType: { ctUnion: number };
  export const PolyFillType: { pftNonZero: number };
  const ClipperLib: { Clipper: typeof Clipper; PolyType: typeof PolyType; ClipType: typeof ClipType; PolyFillType: typeof PolyFillType };
  export default ClipperLib;
}
