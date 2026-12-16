// SPDX-License-Identifier: LGPL-2.1-only
// nest-bench's STEP bridge: OpenCascade (LGPL-2.1) built for the browser, measuring a STEP file's solids the way
// nest-pack's Sheet layout does in Onshape (docs/STEP.md). It only measures: the plate rules themselves are in
// src/import/step/ (TypeScript). Each measurement is made as local-featurescript makes it (its native/occt_bridge),
// so a part comes out as it does there.
//
// Calls: nb_load(bytes, length) reads a file; nb_call(json) runs one request; both return JSON (free it with
// nb_free). Shapes are kept by number: 0 .. n-1 are the file's bodies, later numbers what "cut" makes.
#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GC_MakeSegment.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <ShapeFix_Shape.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TopLoc_Location.hxx>
#include <gp_Trsf.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_ApproxCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <Interface_Static.hxx>
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Message_PrinterOStream.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <ShapeAnalysis_CanonicalRecognition.hxx>
#include <Standard_Failure.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <Quantity_Color.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <gp_Ax3.hxx>
#include <gp_Pln.hxx>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

// ---------------------------------------------------------------- JSON, both ways (only what the calls need)

struct Json {
  enum Kind { Null, Num, Str, Arr, Obj } kind = Null;
  double num = 0;
  std::string str;
  std::vector<Json> arr;
  std::vector<std::pair<std::string, Json>> obj;
  const Json& operator[](const char* key) const {
    static const Json none;
    for (const auto& kv : obj) if (kv.first == key) return kv.second;
    return none;
  }
  bool has(const char* key) const { return (*this)[key].kind != Null; }
};

struct Parser {
  const char* p;
  void ws() { while (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t') ++p; }
  Json value() {
    ws();
    Json j;
    if (*p == '{') {
      j.kind = Json::Obj; ++p; ws();
      if (*p == '}') { ++p; return j; }
      for (;;) {
        ws(); Json k = value(); ws(); if (*p++ != ':') throw std::runtime_error("bad JSON");
        j.obj.emplace_back(k.str, value()); ws();
        if (*p == ',') { ++p; continue; }
        if (*p++ != '}') throw std::runtime_error("bad JSON");
        return j;
      }
    }
    if (*p == '[') {
      j.kind = Json::Arr; ++p; ws();
      if (*p == ']') { ++p; return j; }
      for (;;) {
        j.arr.push_back(value()); ws();
        if (*p == ',') { ++p; continue; }
        if (*p++ != ']') throw std::runtime_error("bad JSON");
        return j;
      }
    }
    if (*p == '"') {
      j.kind = Json::Str; ++p;
      while (*p && *p != '"') { if (*p == '\\' && p[1]) ++p; j.str += *p++; }
      ++p; return j;
    }
    if (!strncmp(p, "null", 4)) { p += 4; return j; }
    if (!strncmp(p, "true", 4)) { p += 4; j.kind = Json::Num; j.num = 1; return j; }
    if (!strncmp(p, "false", 5)) { p += 5; j.kind = Json::Num; j.num = 0; return j; }
    char* end; j.kind = Json::Num; j.num = strtod(p, &end);
    if (end == p) throw std::runtime_error("bad JSON");
    p = end; return j;
  }
};

struct Out {
  std::ostringstream s;
  Out() { s.precision(17); }
  Out& num(double v) { if (std::isfinite(v)) s << v; else s << "null"; return *this; }
  Out& raw(const char* t) { s << t; return *this; }
  Out& text(const std::string& t) {
    s << '"';
    for (unsigned char c : t) {
      if (c == '"' || c == '\\') s << '\\' << c;
      else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); s << b; }
      else s << c;
    }
    s << '"'; return *this;
  }
  Out& xyz(const gp_XYZ& p) { raw("["); num(p.X()); raw(","); num(p.Y()); raw(","); num(p.Z()); return raw("]"); }
};

gp_XYZ xyzOf(const Json& j) { return gp_XYZ(j.arr.at(0).num, j.arr.at(1).num, j.arr.at(2).num); }
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }

// ---------------------------------------------------------------- the shapes kept

struct Kept {
  TopoDS_Shape shape;
  std::string colour;                        // the body's in the file (#rrggbb), or ""
  TopTools_IndexedMapOfShape faces, edges;   // in TopExp::MapShapes order, as local-featurescript numbers them
  bool mapped = false;
};
std::vector<Kept> kept;

Kept& shapeOf(const Json& q) {
  const int i = (int)q["s"].num;
  require(i >= 0 && i < (int)kept.size() && !kept[i].shape.IsNull(), "no such shape");
  Kept& k = kept[i];
  if (!k.mapped) { TopExp::MapShapes(k.shape, TopAbs_FACE, k.faces); TopExp::MapShapes(k.shape, TopAbs_EDGE, k.edges); k.mapped = true; }
  return k;
}
TopoDS_Face faceOf(Kept& k, const Json& i) { return TopoDS::Face(k.faces((int)i.num + 1)); }
TopoDS_Edge edgeOf(Kept& k, const Json& i) { return TopoDS::Edge(k.edges((int)i.num + 1)); }

// ---------------------------------------------------------------- reading a file (as read_step_described)

std::string labelName(const TDF_Label& label) {
  Handle(TDataStd_Name) name;
  if (!label.IsNull() && label.FindAttribute(TDataStd_Name::GetID(), name)) return TCollection_AsciiString(name->Get()).ToCString();
  return {};
}

struct Body { std::string name; TopoDS_Shape shape; bool solid; std::string colour; };

// Colours as the file gives them (for the previews): the reader's, while load runs.
Handle(XCAFDoc_ShapeTool) shapes;
Handle(XCAFDoc_ColorTool) colours;

bool colourAt(const TDF_Label& l, Quantity_Color& c) {
  return !l.IsNull() && (colours->GetColor(l, XCAFDoc_ColorSurf, c) || colours->GetColor(l, XCAFDoc_ColorGen, c));
}

std::string hex(const Quantity_Color& c) {
  Standard_Real r, g, b;
  c.Values(r, g, b, Quantity_TOC_sRGB);
  char s[8];
  std::snprintf(s, sizeof s, "#%02x%02x%02x", int(std::lround(r * 255)), int(std::lround(g * 255)), int(std::lround(b * 255)));
  return s;
}

// A body's colour: its solid's, else its product's or the instance's, else the first of its product's coloured faces
// (a part coloured face by face); "" when the file has none.
std::string colourOf(const TDF_Label& instance, const TDF_Label& referred, const TopoDS_Shape& solid) {
  Quantity_Color c;
  TDF_Label sub;
  if (!solid.IsNull() && shapes->FindSubShape(referred, solid, sub) && colourAt(sub, c)) return hex(c);
  if (colourAt(referred, c) || colourAt(instance, c)) return hex(c);
  TDF_LabelSequence subs;
  shapes->GetSubShapes(referred, subs);
  for (Standard_Integer i = 1; i <= subs.Length(); ++i) if (colourAt(subs.Value(i), c)) return hex(c);
  return "";
}

// The solids, then the shells outside a solid, below a label, in file order, each with its product's name.
void collect(const TDF_Label& label, const TopLoc_Location& at, TopTools_IndexedMapOfShape& seen, TopTools_IndexedMapOfShape& inSolids,
             std::vector<Body>& bodies) {
  TDF_Label referred = label;
  TopLoc_Location here = at;
  if (XCAFDoc_ShapeTool::IsReference(label)) {
    XCAFDoc_ShapeTool::GetReferredShape(label, referred);
    here = at * XCAFDoc_ShapeTool::GetLocation(label);
  }
  if (XCAFDoc_ShapeTool::IsAssembly(referred)) {
    TDF_LabelSequence parts;
    XCAFDoc_ShapeTool::GetComponents(referred, parts);
    for (Standard_Integer i = 1; i <= parts.Length(); ++i) collect(parts.Value(i), here, seen, inSolids, bodies);
    return;
  }
  const std::string product = labelName(referred).empty() ? labelName(label) : labelName(referred);
  const TopoDS_Shape base = XCAFDoc_ShapeTool::GetShape(referred), shape = base.Located(here);
  // (the solids as the product holds them, side by side with the placed ones, to find their colours)
  TopExp_Explorer own(base, TopAbs_SOLID);
  for (TopExp_Explorer it(shape, TopAbs_SOLID); it.More(); it.Next(), own.Next()) {
    if (seen.Contains(it.Current())) continue;
    seen.Add(it.Current()); TopExp::MapShapes(it.Current(), TopAbs_SHELL, inSolids);
    bodies.push_back({product, it.Current(), true, own.More() ? colourOf(label, referred, own.Current()) : ""});
  }
  for (TopExp_Explorer it(shape, TopAbs_SHELL); it.More(); it.Next()) {
    if (inSolids.Contains(it.Current())) continue;
    inSolids.Add(it.Current());
    bodies.push_back({product, it.Current(), false, colourOf(label, referred, TopoDS_Shape())});
  }
}

std::string load(const char* bytes, size_t length) {
  kept.clear();
  Interface_Static::SetCVal("xstep.cascade.unit", "MM");
  Handle(TDocStd_Document) doc = new TDocStd_Document("XmlXCAF");
  STEPCAFControl_Reader reader;
  reader.SetNameMode(true);
  reader.SetColorMode(true);
  std::string text(bytes, length);
  std::istringstream in(text);
  require(reader.ReadStream("file.step", in) == IFSelect_RetDone, "This STEP file cannot be read.");
  require(reader.Transfer(doc), "The shapes in this STEP file cannot be read.");
  const auto tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  shapes = tool;
  colours = XCAFDoc_DocumentTool::ColorTool(doc->Main());
  TDF_LabelSequence roots;
  tool->GetFreeShapes(roots);
  TopTools_IndexedMapOfShape seen, inSolids;
  std::vector<Body> bodies;
  for (Standard_Integer i = 1; i <= roots.Length(); ++i) collect(roots.Value(i), TopLoc_Location(), seen, inSolids, bodies);
  Out o; o.raw("{\"bodies\":[");
  for (size_t i = 0; i < bodies.size(); ++i) {
    Kept k; k.shape = bodies[i].shape; k.colour = bodies[i].colour; kept.push_back(k);
    o.raw(i ? "," : "").raw("{\"name\":").text(bodies[i].name).raw(",\"solid\":").raw(bodies[i].solid ? "true" : "false");
    if (!bodies[i].colour.empty()) o.raw(",\"colour\":").text(bodies[i].colour);
    o.raw("}");
  }
  o.raw("]}");
  shapes.Nullify();
  colours.Nullify();
  return o.s.str();
}

// ---------------------------------------------------------------- what a face or an edge is (as geometry_kind)

// "plane", "cylinder" or "other"
const char* faceKind(const TopoDS_Face& face) {
  const auto type = BRepAdaptor_Surface(face).GetType();
  if (type == GeomAbs_Plane) return "plane";
  if (type == GeomAbs_Cylinder) return "cylinder";
  if (type == GeomAbs_Cone || type == GeomAbs_Sphere || type == GeomAbs_Torus) return "other";
  ShapeAnalysis_CanonicalRecognition canonical(face);
  gp_Pln plane;
  if (canonical.IsPlane(Precision::Confusion(), plane)) return "plane";
  canonical.ClearStatus();
  gp_Cylinder cylinder;
  if (canonical.IsCylinder(Precision::Confusion(), cylinder)) return "cylinder";
  return "other";
}

// "line", "arc" (a circle or a part of one) or "curve"
const char* edgeKind(const TopoDS_Edge& edge) {
  if (BRep_Tool::Degenerated(edge)) return "none";
  BRepAdaptor_Curve curve(edge);
  if (curve.GetType() == GeomAbs_Line) return "line";
  if (curve.GetType() == GeomAbs_Circle) return "arc";
  ShapeAnalysis_CanonicalRecognition canonical(edge);
  gp_Lin line;
  if (canonical.IsLine(Precision::Confusion(), line)) return "line";
  canonical.ClearStatus();
  gp_Circ circle;
  if (canonical.IsCircle(Precision::Confusion(), circle)) return "arc";
  return "curve";
}

// A plane face's normal, out of the solid, and a point on it (as analytic_geometry, kind 3).
bool planeOf(const TopoDS_Face& face, gp_Pnt& origin, gp_Dir& normal) {
  BRepAdaptor_Surface surface(face);
  gp_Pln plane;
  if (surface.GetType() == GeomAbs_Plane) plane = surface.Plane();
  else {
    ShapeAnalysis_CanonicalRecognition canonical(face);
    if (!canonical.IsPlane(Precision::Confusion(), plane)) return false;
  }
  origin = plane.Location();
  normal = plane.Axis().Direction();
  const double u = surface.FirstUParameter() / 2 + surface.LastUParameter() / 2;
  const double v = surface.FirstVParameter() / 2 + surface.LastVParameter() / 2;
  BRepLProp_SLProps properties(surface, u, v, 1, Precision::Confusion());
  if (properties.IsNormalDefined() && normal.Dot(properties.Normal()) < 0) normal.Reverse();
  if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
  return true;
}

// A face's area (as integrate_surface).
double areaOf(const TopoDS_Face& face) {
  GProp_GProps part;
  if (BRepAdaptor_Surface(face).GetType() == GeomAbs_SurfaceOfExtrusion) BRepGProp::SurfaceProperties(face, part);
  else BRepGProp::SurfaceProperties(face, part, 1e-9);
  return part.Mass();
}

// The edges Onshape doesn't have (as kernel_only_entities): degenerate ones, and seams of one face.
TopTools_IndexedMapOfShape hiddenEdges(const TopoDS_Shape& shape) {
  TopTools_IndexedMapOfShape hidden;
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  for (int i = 1; i <= edgeFaces.Extent(); ++i) {
    const auto edge = TopoDS::Edge(edgeFaces.FindKey(i));
    bool closed = false;
    TopTools_IndexedMapOfShape faces;
    for (TopTools_ListIteratorOfListOfShape it(edgeFaces(i)); it.More(); it.Next()) {
      faces.Add(it.Value());
      if (BRep_Tool::IsClosed(edge, TopoDS::Face(it.Value()))) closed = true;
    }
    if (BRep_Tool::Degenerated(edge) || (closed && faces.Extent() == 1)) hidden.Add(edge);
  }
  return hidden;
}

// {s} -> faces [{kind, n, o, area, axis}], edges [{kind, d}], faceEdges [[edge numbers]] (the edges Onshape has)
std::string topology(const Json& q) {
  Kept& k = shapeOf(q);
  const auto hidden = hiddenEdges(k.shape);
  Out o; o.raw("{\"faces\":[");
  for (int i = 1; i <= k.faces.Extent(); ++i) {
    const auto face = TopoDS::Face(k.faces(i));
    const char* kind = faceKind(face);
    o.raw(i > 1 ? "," : "").raw("{\"kind\":\"").raw(kind).raw("\"");
    gp_Pnt origin; gp_Dir normal;
    if (!strcmp(kind, "plane") && planeOf(face, origin, normal)) {
      o.raw(",\"n\":").xyz(normal.XYZ()).raw(",\"o\":").xyz(origin.XYZ()).raw(",\"area\":").num(areaOf(face));
    }
    if (!strcmp(kind, "cylinder")) {
      BRepAdaptor_Surface surface(face);
      gp_Ax1 axis;
      if (surface.GetType() == GeomAbs_Cylinder) axis = surface.Cylinder().Axis();
      else { ShapeAnalysis_CanonicalRecognition c(face); gp_Cylinder cyl; c.IsCylinder(Precision::Confusion(), cyl); axis = cyl.Axis(); }
      o.raw(",\"axis\":").xyz(axis.Direction().XYZ());
    }
    o.raw("}");
  }
  o.raw("],\"edges\":[");
  for (int i = 1; i <= k.edges.Extent(); ++i) {
    const auto edge = TopoDS::Edge(k.edges(i));
    const char* kind = hidden.Contains(edge) ? "hidden" : edgeKind(edge);
    o.raw(i > 1 ? "," : "").raw("{\"kind\":\"").raw(kind).raw("\"");
    if (!strcmp(kind, "line")) {
      BRepAdaptor_Curve curve(edge);
      gp_Dir d;
      if (curve.GetType() == GeomAbs_Line) d = curve.Line().Direction();
      else { ShapeAnalysis_CanonicalRecognition c(edge); gp_Lin line; c.IsLine(Precision::Confusion(), line); d = line.Direction(); }
      o.raw(",\"d\":").xyz(d.XYZ());
    }
    o.raw("}");
  }
  o.raw("],\"faceEdges\":[");
  for (int i = 1; i <= k.faces.Extent(); ++i) {
    o.raw(i > 1 ? "," : "").raw("[");
    TopTools_IndexedMapOfShape mine;
    TopExp::MapShapes(k.faces(i), TopAbs_EDGE, mine);
    bool first = true;
    for (int j = 1; j <= mine.Extent(); ++j) {
      if (hidden.Contains(mine(j))) continue;
      o.raw(first ? "" : ",").num(k.edges.FindIndex(mine(j)) - 1); first = false;
    }
    o.raw("]");
  }
  o.raw("]}");
  return o.s.str();
}

// ---------------------------------------------------------------- boxes, centroids, mass (as bounding_box, integrate_solid, mass_properties)

gp_Trsf frameOf(const Json& q) {
  gp_Trsf t;
  t.SetTransformation(gp_Ax3(gp_Pnt(xyzOf(q["o"])), gp_Dir(xyzOf(q["z"])), gp_Dir(xyzOf(q["x"]))));
  return t;
}

// {s, faces?, o, x, z} -> {min, max}: the tight box of the shape (or of some of its faces) in a frame
std::string box(const Json& q) {
  Kept& k = shapeOf(q);
  TopoDS_Shape what = k.shape;
  if (q.has("faces")) {
    BRep_Builder b; TopoDS_Compound c; b.MakeCompound(c);
    for (const auto& i : q["faces"].arr) b.Add(c, faceOf(k, i));
    what = c;
  }
  BRepBuilderAPI_Transform moved(what, frameOf(q), true, false);
  Bnd_Box bb;
  BRepBndLib::AddOptimal(moved.Shape(), bb, false, false);
  require(!bb.IsVoid(), "empty box");
  double x0, y0, z0, x1, y1, z1;
  bb.Get(x0, y0, z0, x1, y1, z1);
  Out o; o.raw("{\"min\":").xyz(gp_XYZ(x0, y0, z0)).raw(",\"max\":").xyz(gp_XYZ(x1, y1, z1)).raw("}");
  return o.s.str();
}

GProp_GProps solidProperties(const TopoDS_Shape& solid) {
  bool spline = false;
  for (TopExp_Explorer f(solid, TopAbs_FACE); f.More(); f.Next()) {
    const auto type = BRepAdaptor_Surface(TopoDS::Face(f.Current())).GetType();
    spline = spline || type == GeomAbs_BSplineSurface || type == GeomAbs_BezierSurface || type == GeomAbs_SurfaceOfExtrusion ||
             type == GeomAbs_SurfaceOfRevolution || type == GeomAbs_OffsetSurface;
  }
  const auto ok = [](double error, double limit) { return std::isfinite(error) && error >= 0 && error <= limit; };
  GProp_GProps part;
  const double first = spline ? BRepGProp::VolumePropertiesGK(solid, part, 1e-8, true, true, true) : BRepGProp::VolumeProperties(solid, part, 1e-9);
  if (ok(first, 1e-7)) return part;
  for (const double eps : {1e-6, 1e-4}) {
    GProp_GProps gk;
    if (ok(BRepGProp::VolumePropertiesGK(solid, gk, eps, true, true, true), 1e-5)) return gk;
    GProp_GProps gauss;
    if (ok(BRepGProp::VolumeProperties(solid, gauss, eps), 1e-5)) return gauss;
  }
  GProp_GProps fixed;
  BRepGProp::VolumeProperties(solid, fixed, false, true, true);
  return fixed;
}

// {s} -> [x, y, z]: the centre of the solid's volume
std::string centroid(const Json& q) {
  Kept& k = shapeOf(q);
  GProp_GProps all;
  for (TopExp_Explorer it(k.shape, TopAbs_SOLID); it.More(); it.Next()) all.Add(solidProperties(it.Current()));
  require(all.Mass() > 0, "no volume");
  Out o; o.xyz(all.CentreOfMass().XYZ());
  return o.s.str();
}

// {s, edges, o, x, z} -> {length, centroid, inertia}: the edges as wires of unit density, about a frame
std::string edgeMass(const Json& q) {
  Kept& k = shapeOf(q);
  GProp_GProps all;
  for (const auto& i : q["edges"].arr) {
    GProp_GProps part;
    BRepGProp::LinearProperties(edgeOf(k, i), part, true, false);
    if (part.Mass() > 0) all.Add(part);
  }
  const double length = all.Mass();
  require(length > 0, "no length");
  const auto centre = all.CentreOfMass();
  // (plain arrays: gp_Mat's SetValue gave garbage in this build)
  const gp_Mat raw = all.MatrixOfInertia();
  double M[3][3];
  for (int i = 0; i < 3; ++i) for (int j = 0; j < 3; ++j) M[i][j] = raw.Value(i + 1, j + 1);
  const gp_XYZ o0 = xyzOf(q["o"]);
  const double d[3] = {centre.X() - o0.X(), centre.Y() - o0.Y(), centre.Z() - o0.Z()};
  const double dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  for (int i = 0; i < 3; ++i) for (int j = 0; j < 3; ++j) M[i][j] += length * ((i == j ? dd : 0) - d[i] * d[j]);
  const gp_XYZ X = gp_Dir(xyzOf(q["x"])).XYZ(), Z = gp_Dir(xyzOf(q["z"])).XYZ();
  const gp_XYZ Y = Z.Crossed(X);
  const double A[3][3] = {{X.X(), X.Y(), X.Z()}, {Y.X(), Y.Y(), Y.Z()}, {Z.X(), Z.Y(), Z.Z()}};
  Out o; o.raw("{\"length\":").num(length).raw(",\"centroid\":[");
  for (int i = 0; i < 3; ++i) o.raw(i ? "," : "").num(A[i][0] * d[0] + A[i][1] * d[1] + A[i][2] * d[2]);
  o.raw("],\"inertia\":[");
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) {
      double v = 0;
      for (int a = 0; a < 3; ++a) for (int b = 0; b < 3; ++b) v += A[i][a] * M[a][b] * A[j][b];
      o.raw(i || j ? "," : "").num(v);
    }
  o.raw("]}");
  return o.s.str();
}

// ---------------------------------------------------------------- edges: points along them, and their splines

// As edge_spline: the edge's span of its B-spline curve, with its own parameters.
Handle(Geom_BSplineCurve) edgeSpline(const TopoDS_Edge& edge, bool seam) {
  double first = 0, last = 0;
  const Handle(Geom_Curve) basis = BRep_Tool::Curve(edge, first, last);
  if (basis.IsNull()) return nullptr;
  Handle(Geom_BSplineCurve) spline = Handle(Geom_BSplineCurve)::DownCast(basis);
  const Handle(Geom_BezierCurve) bezier = Handle(Geom_BezierCurve)::DownCast(basis);
  if (!bezier.IsNull()) spline = GeomConvert::CurveToBSplineCurve(bezier);
  if (spline.IsNull()) return nullptr;
  spline = Handle(Geom_BSplineCurve)::DownCast(spline->Copy());
  const double pc = Precision::PConfusion();
  if (spline->IsPeriodic() && std::abs((last - first) - (spline->LastParameter() - spline->FirstParameter())) <= pc) {
    if (seam) {
      spline->InsertKnot(first, spline->Degree(), pc);
      for (int i = 1; i <= spline->NbKnots(); ++i)
        if (std::abs(spline->Knot(i) - first) <= pc) { spline->SetOrigin(i); break; }
    }
    return spline;
  }
  const bool whole = first <= spline->FirstParameter() + pc && last >= spline->LastParameter() - pc;
  if (!whole) spline->Segment(first, last);
  return spline;
}

// As conic_spline: a circle or an ellipse as rational cubic pieces of at most a half turn, knots over 0 to 1.
Handle(Geom_BSplineCurve) conicSpline(const gp_Ax2& axes, double a, double b, double first, double last) {
  const double pi = std::acos(-1.0);
  const double span = last - first;
  const int n = std::max(1, (int)std::ceil(span / pi - 1e-9));
  const gp_XYZ c = axes.Location().XYZ(), x = gp_Vec(axes.XDirection()).XYZ(), y = gp_Vec(axes.YDirection()).XYZ();
  auto at = [&](double t) { return c + x * (a * std::cos(t)) + y * (b * std::sin(t)); };
  TColgp_Array1OfPnt poles(1, 3 * n + 1);
  TColStd_Array1OfReal weights(1, 3 * n + 1);
  for (int i = 0; i < n; ++i) {
    const double t0 = first + span * i / n, t1 = first + span * (i + 1) / n, h = (t1 - t0) / 2, tm = t0 + h;
    const gp_XYZ h0 = at(t0), h2 = at(t1);
    const double w1 = std::cos(h);
    const gp_XYZ h1 = c * w1 + x * (a * std::cos(tm)) + y * (b * std::sin(tm));
    const double wa = (1 + 2 * w1) / 3, wb = (2 * w1 + 1) / 3;
    poles(3 * i + 1) = gp_Pnt(h0); weights(3 * i + 1) = 1;
    poles(3 * i + 2) = gp_Pnt((h0 + h1 * 2) / (3 * wa)); weights(3 * i + 2) = wa;
    poles(3 * i + 3) = gp_Pnt((h1 * 2 + h2) / (3 * wb)); weights(3 * i + 3) = wb;
    if (i == n - 1) { poles(3 * n + 1) = gp_Pnt(h2); weights(3 * n + 1) = 1; }
  }
  TColStd_Array1OfReal knots(1, n + 1);
  TColStd_Array1OfInteger mults(1, n + 1);
  for (int i = 0; i <= n; ++i) { knots(i + 1) = (double)i / n; mults(i + 1) = (i == 0 || i == n) ? 4 : 3; }
  return new Geom_BSplineCurve(poles, weights, knots, mults, 3);
}

// As fill_bspline, without periodic unrolling's pole search when it isn't periodic: degree, knots (the whole sequence),
// poles, weights (rational only), periodic.
void writeSpline(Out& o, const Handle(Geom_BSplineCurve)& spline, bool forcePeriodic) {
  const int degree = spline->Degree(), count = spline->NbPoles();
  std::vector<gp_Pnt> poles;
  std::vector<double> weights, knots;
  for (int i = 1; i <= count; ++i) { poles.push_back(spline->Pole(i)); weights.push_back(spline->Weight(i)); }
  const bool periodic = spline->IsPeriodic();
  if (!periodic) {
    TColStd_Array1OfReal sequence(1, count + degree + 1);
    spline->KnotSequence(sequence);
    for (int i = 1; i <= count + degree + 1; ++i) knots.push_back(sequence(i));
  } else {
    // Unrolled as Parasolid lists it (fill_bspline): degree + 1 - m knots of the neighbouring periods each side.
    std::vector<double> period;
    for (int i = 1; i <= spline->NbKnots() - 1; ++i)
      for (int j = 0; j < spline->Multiplicity(i); ++j) period.push_back(spline->Knot(i));
    require((int)period.size() == count, "unexpected periodic knots");
    const int seam = std::min(spline->Multiplicity(1), degree);
    const int lead = degree + 1 - seam;
    const int total = count + degree + 1 - seam;
    const double length = spline->Knot(spline->NbKnots()) - spline->Knot(1);
    for (int j = -lead; j <= count + degree; ++j) {
      const int wrap = (j % count + count) % count;
      const int turns = (j - wrap) / count;
      knots.push_back(period[wrap] + turns * length);
    }
    // the pole rotation that gives OCCT's curve back
    auto deBoor = [&](const std::vector<gp_Pnt>& p, double u) {
      int k = degree;
      while (k + 1 < (int)p.size() && knots[k + 1] <= u) ++k;
      std::vector<gp_XYZ> d(degree + 1);
      for (int j = 0; j <= degree; ++j) d[j] = p[k - degree + j].XYZ();
      for (int r = 1; r <= degree; ++r)
        for (int j = degree; j >= r; --j) {
          const int i = k - degree + j;
          const double s = knots[i + degree - r + 1] - knots[i];
          const double alpha = s > 0 ? (u - knots[i]) / s : 0.0;
          d[j] = d[j - 1] * (1.0 - alpha) + d[j] * alpha;
        }
      return gp_Pnt(d[degree]);
    };
    int best = -1; double error = 0;
    for (int shift = 0; shift < count; ++shift) {
      std::vector<gp_Pnt> rolled;
      for (int j = 0; j < total; ++j) rolled.push_back(poles[(j + shift) % count]);
      double worst = 0;
      for (int s = 0; s < 7; ++s) {
        const double u = spline->Knot(1) + length * (s + 0.5) / 7.0;
        worst = std::max(worst, deBoor(rolled, u).Distance(spline->Value(u)));
      }
      if (best < 0 || worst < error) { best = shift; error = worst; }
    }
    require(!spline->IsRational(), "rational periodic splines are not read yet");
    std::vector<gp_Pnt> rolled; std::vector<double> rolledWeights;
    for (int j = 0; j < total; ++j) { rolled.push_back(poles[(j + best) % count]); rolledWeights.push_back(weights[(j + best) % count]); }
    poles = rolled; weights = rolledWeights;
  }
  o.raw("{\"degree\":").num(degree).raw(",\"knots\":[");
  for (size_t i = 0; i < knots.size(); ++i) o.raw(i ? "," : "").num(knots[i]);
  o.raw("],\"points\":[");
  for (size_t i = 0; i < poles.size(); ++i) o.raw(i ? "," : "").xyz(poles[i].XYZ());
  o.raw("]");
  if (spline->IsRational()) {
    o.raw(",\"weights\":[");
    for (size_t i = 0; i < weights.size(); ++i) o.raw(i ? "," : "").num(weights[i]);
    o.raw("]");
  }
  o.raw(",\"periodic\":").raw(periodic || forcePeriodic ? "true" : "false").raw("}");
}

// As edge_bspline with a tolerance of 1e-7 m, not cubic, rational allowed, seam (the edge bounds a face).
void splineOf(Out& o, const TopoDS_Edge& edge) {
  BRepAdaptor_Curve curve(edge);
  const double first = curve.FirstParameter(), last = curve.LastParameter();
  Handle(Geom_BSplineCurve) spline;
  bool closedConic = false;
  switch (curve.GetType()) {
    case GeomAbs_Line: {
      TColgp_Array1OfPnt poles(1, 2); poles(1) = curve.Value(first); poles(2) = curve.Value(last);
      TColStd_Array1OfReal knots(1, 2); knots(1) = 0; knots(2) = 1;
      TColStd_Array1OfInteger mults(1, 2); mults(1) = 2; mults(2) = 2;
      spline = new Geom_BSplineCurve(poles, knots, mults, 1);
      break;
    }
    case GeomAbs_Circle: {
      const gp_Circ circle = curve.Circle();
      closedConic = BRep_Tool::IsClosed(edge) || last - first >= 2 * std::acos(-1.0) - 1e-9;
      spline = conicSpline(circle.Position(), circle.Radius(), circle.Radius(), first, last);
      break;
    }
    case GeomAbs_Ellipse: {
      const gp_Elips ellipse = curve.Ellipse();
      closedConic = BRep_Tool::IsClosed(edge) || last - first >= 2 * std::acos(-1.0) - 1e-9;
      spline = conicSpline(ellipse.Position(), ellipse.MajorRadius(), ellipse.MinorRadius(), first, last);
      break;
    }
    case GeomAbs_BSplineCurve: case GeomAbs_BezierCurve: spline = edgeSpline(edge, true); break;
    default: break;
  }
  const double tolerance = 1e-4;   // mm: 1e-7 m
  if (spline.IsNull()) {
    double f = 0, l = 0;
    const Handle(Geom_Curve) basis = BRep_Tool::Curve(edge, f, l);
    require(!basis.IsNull(), "an edge has no curve");
    GeomConvert_ApproxCurve approx(new Geom_TrimmedCurve(basis, f, l), tolerance, GeomAbs_C2, 200, 8);
    require(approx.HasResult() && approx.MaxError() <= tolerance, "an edge cannot be followed closely enough");
    spline = approx.Curve();
  }
  if (edge.Orientation() == TopAbs_REVERSED) spline->Reverse();
  writeSpline(o, spline, closedConic);
}

// {s, edges, splines?} -> [{points (5, at 0, 1/4 .. 1 of its length, along the edge), spline?}]
std::string edgeData(const Json& q) {
  Kept& k = shapeOf(q);
  std::vector<int> splines;
  for (const auto& i : q["splines"].arr) splines.push_back((int)i.num);
  Out o; o.raw("[");
  bool firstEdge = true;
  for (const auto& i : q["edges"].arr) {
    const auto edge = edgeOf(k, i);
    const bool reversed = edge.Orientation() == TopAbs_REVERSED;
    BRepAdaptor_Curve curve(edge);
    const double first = curve.FirstParameter(), last = curve.LastParameter(), span = last - first;
    const double tolerance = Precision::Confusion();
    const double length = GCPnts_AbscissaPoint::Length(curve, first, last, tolerance);
    o.raw(firstEdge ? "" : ",").raw("{\"points\":["); firstEdge = false;
    for (int s = 0; s <= 4; ++s) {
      double fraction = s / 4.0;
      if (reversed) fraction = 1 - fraction;
      double parameter = fraction == 0 ? first : (fraction == 1 ? last : first + span * fraction);
      if (fraction > 0 && fraction < 1) {
        GCPnts_AbscissaPoint point(tolerance, curve, length * fraction, first);
        require(point.IsDone(), "an edge's length cannot be measured");
        parameter = std::clamp(point.Parameter(), first, last);
      }
      o.raw(s ? "," : "").xyz(curve.Value(parameter).XYZ());
    }
    o.raw("]");
    if (std::find(splines.begin(), splines.end(), (int)i.num) != splines.end()) { o.raw(",\"spline\":"); splineOf(o, edge); }
    o.raw("}");
  }
  o.raw("]");
  return o.s.str();
}

// ---------------------------------------------------------------- faces' normals, a line through the part, a cut

// {s, face, uv: [u, v, ...] (0 to 1 over the face's bounds)} -> [[x, y, z] or null, ...]: the face's normals there
std::string normals(const Json& q) {
  Kept& k = shapeOf(q);
  const auto face = faceOf(k, q["face"]);
  double u0, u1, v0, v1;
  BRepTools::UVBounds(face, u0, u1, v0, v1);
  BRepAdaptor_Surface surface(face);
  Out o; o.raw("[");
  const auto& uv = q["uv"].arr;
  for (size_t i = 0; i + 1 < uv.size(); i += 2) {
    const double u = uv[i].num == 0 ? u0 : (uv[i].num == 1 ? u1 : u0 + (u1 - u0) * uv[i].num);
    const double v = uv[i + 1].num == 0 ? v0 : (uv[i + 1].num == 1 ? v1 : v0 + (v1 - v0) * uv[i + 1].num);
    BRepLProp_SLProps properties(surface, u, v, 1, Precision::Confusion());
    o.raw(i ? "," : "");
    if (!properties.IsNormalDefined()) { o.raw("null"); continue; }
    gp_Dir normal = properties.Normal();
    if (face.Orientation() == TopAbs_REVERSED) normal.Reverse();
    o.xyz(normal.XYZ());
  }
  o.raw("]");
  return o.s.str();
}

// {s, p, d} -> distance from the shape to the endless line through p along d
std::string lineDistance(const Json& q) {
  Kept& k = shapeOf(q);
  const TopoDS_Edge line = BRepBuilderAPI_MakeEdge(gp_Lin(gp_Pnt(xyzOf(q["p"])), gp_Dir(xyzOf(q["d"])))).Edge();
  BRepExtrema_DistShapeShape extrema(k.shape, line);
  require(extrema.IsDone(), "a distance cannot be measured");
  Out o; o.num(extrema.Value());
  return o.s.str();
}

// {s, o, n} -> {s}: the shape split by the plane through o square to n, as a new shape
std::string cut(const Json& q) {
  Kept& k = shapeOf(q);
  Bnd_Box bb;
  BRepBndLib::Add(k.shape, bb, false);
  const double size = 4 * std::sqrt(bb.SquareExtent()) + 1;
  const gp_Pln plane(gp_Pnt(xyzOf(q["o"])), gp_Dir(xyzOf(q["n"])));
  const TopoDS_Face tool = BRepBuilderAPI_MakeFace(plane, -size, size, -size, size).Face();
  BRepAlgoAPI_Splitter splitter;
  TopTools_ListOfShape arguments, tools;
  arguments.Append(k.shape); tools.Append(tool);
  splitter.SetArguments(arguments); splitter.SetTools(tools);
  splitter.Build();
  require(splitter.IsDone(), "the part cannot be cut");
  // each piece a body of its own, as opSplitPart makes them: the pieces share the cut face, and one shape would list
  // it once (looking one way)
  BRep_Builder builder; TopoDS_Compound pieces; builder.MakeCompound(pieces);
  for (TopExp_Explorer it(splitter.Shape(), TopAbs_SOLID); it.More(); it.Next()) builder.Add(pieces, BRepBuilderAPI_Copy(it.Current()).Shape());
  Kept made; made.shape = pieces;
  kept.push_back(made);
  Out o; o.raw("{\"s\":").num((double)kept.size() - 1).raw("}");
  return o.s.str();
}

// ---------------------------------------------------------------- writing a nested job (STEP out)

// The parts to write, each once, in the part's own frame: kept apart from the file's bodies (a new file clears those).
// Each with its move into the part's frame, kept apart from the shape: XCAF names a located shape's copy, not it.
struct Product { TopoDS_Shape shape; gp_Trsf frame; std::string colour; };
std::vector<Product> products;
std::string written;

// 12 numbers, 3 x 4, rows x, y, z: a move (a turn and a shift)
gp_Trsf trsfOf(const Json& m) {
  require(m.arr.size() == 12, "a move needs 12 numbers");
  gp_Trsf t;
  t.SetValues(m.arr[0].num, m.arr[1].num, m.arr[2].num, m.arr[3].num, m.arr[4].num, m.arr[5].num, m.arr[6].num, m.arr[7].num,
              m.arr[8].num, m.arr[9].num, m.arr[10].num, m.arr[11].num);
  return t;
}

// A body of the file moved into the part's frame, as a product.
std::string product(const Json& q) {
  Kept& k = shapeOf(q);
  products.push_back({k.shape.Located(TopLoc_Location()), trsfOf(q["m"]) * k.shape.Location().Transformation(), k.colour});
  Out o; o.raw("{\"product\":").num((double)products.size() - 1).raw("}"); return o.s.str();
}

// A loop as nest-layout writes it (x, y, edge; mm) as a wire at z = 0: lines, arcs (bulges), B-splines.
TopoDS_Wire wireOf(const Json& loop) {
  const auto& a = loop.arr;
  require(a.size() >= 3 && a.size() % 3 == 0, "a loop needs x, y, edge triples");
  BRepBuilderAPI_MakeWire wire;
  const size_t n = a.size() / 3;
  for (size_t i = 0; i < n; ++i) {
    const gp_Pnt p(a[3 * i].num, a[3 * i + 1].num, 0), q(a[(3 * i + 3) % a.size()].num, a[(3 * i + 4) % a.size()].num, 0);
    const Json& e = a[3 * i + 2];
    TopoDS_Edge edge;
    if (e.kind == Json::Obj) {
      const int degree = (int)e["degree"].num;
      const auto& pts = e["points"].arr;
      const size_t poles = pts.size() / 2;
      TColgp_Array1OfPnt P(1, (int)poles);
      for (size_t k = 0; k < poles; ++k) P.SetValue((int)k + 1, gp_Pnt(pts[2 * k].num, pts[2 * k + 1].num, 0));
      std::vector<double> u; std::vector<int> mult;
      for (const auto& k : e["knots"].arr) { if (!u.empty() && std::abs(k.num - u.back()) < 1e-12) ++mult.back(); else { u.push_back(k.num); mult.push_back(1); } }
      TColStd_Array1OfReal U(1, (int)u.size()); TColStd_Array1OfInteger M(1, (int)u.size());
      for (size_t k = 0; k < u.size(); ++k) { U.SetValue((int)k + 1, u[k]); M.SetValue((int)k + 1, mult[k]); }
      Handle(Geom_BSplineCurve) c;
      if (e.has("weights")) {
        TColStd_Array1OfReal W(1, (int)poles);
        for (size_t k = 0; k < poles; ++k) W.SetValue((int)k + 1, e["weights"].arr.at(k).num);
        c = new Geom_BSplineCurve(P, W, U, M, degree);
      } else {
        c = new Geom_BSplineCurve(P, U, M, degree);
      }
      edge = BRepBuilderAPI_MakeEdge(c, p, q).Edge();
    } else if (std::abs(e.num) < 1e-9) {
      if (p.Distance(q) < 1e-7) continue;
      edge = BRepBuilderAPI_MakeEdge(GC_MakeSegment(p, q).Value()).Edge();
    } else {
      // a bulge: tan(sweep / 4), positive counterclockwise; its middle point lies off the chord by bulge * chord / 2
      const double dx = q.X() - p.X(), dy = q.Y() - p.Y();
      const double sag = e.num / 2;
      const gp_Pnt mid((p.X() + q.X()) / 2 + sag * dy, (p.Y() + q.Y()) / 2 - sag * dx, 0);
      if (p.Distance(q) < 1e-7) continue;
      edge = BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(p, mid, q).Value()).Edge();
    }
    wire.Add(edge);
    require(wire.IsDone(), "a loop's edges don't join");
  }
  return wire.Wire();
}

// A part drawn in 2D (outline and holes, mm), stood up to its thickness, as a product.
std::string extrude(const Json& q) {
  BRepBuilderAPI_MakeFace face(wireOf(q["outline"]), true);
  for (const auto& h : q["holes"].arr) face.Add(TopoDS::Wire(wireOf(h).Reversed()));
  require(face.IsDone(), "the outline can't be made a face");
  ShapeFix_Shape fix(face.Face());
  fix.Perform();
  products.push_back({BRepPrimAPI_MakePrism(fix.Shape(), gp_Vec(0, 0, q["t"].num)).Shape(), gp_Trsf(), q.has("colour") ? q["colour"].str : std::string()});
  Out o; o.raw("{\"product\":").num((double)products.size() - 1).raw("}"); return o.s.str();
}

// The job as one STEP: an assembly per sheet (its sheet, then its parts placed), all in one assembly named for the job.
std::string writeJob(const Json& q) {
  Interface_Static::SetCVal("write.step.unit", "MM");
  Interface_Static::SetCVal("xstep.cascade.unit", "MM");
  Handle(TDocStd_Document) doc = new TDocStd_Document("XmlXCAF");
  const auto tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  const auto paint = XCAFDoc_DocumentTool::ColorTool(doc->Main());
  const auto named = [](const TDF_Label& l, const std::string& name) { TDataStd_Name::Set(l, TCollection_ExtendedString(name.c_str(), true)); };
  std::vector<TDF_Label> labels(products.size());
  const auto& names = q["products"].arr;
  for (size_t i = 0; i < products.size(); ++i) {
    labels[i] = tool->AddShape(products[i].shape, false);
    named(labels[i], i < names.size() ? names[i].str : "part");
    // its colour as the file gave it (the reader's sRGB)
    const std::string& c = products[i].colour;
    if (c.size() == 7 && c[0] == '#') {
      const auto h = [&](int k) { return std::strtol(c.substr(k, 2).c_str(), nullptr, 16) / 255.0; };
      paint->SetColor(labels[i], Quantity_Color(h(1), h(3), h(5), Quantity_TOC_sRGB), XCAFDoc_ColorSurf);
    }
  }
  const TDF_Label job = tool->NewShape();
  named(job, q["name"].str.empty() ? std::string("nested") : q["name"].str);
  for (const auto& sheet : q["sheets"].arr) {
    const TDF_Label assembly = tool->NewShape();
    named(assembly, sheet["name"].str);
    const double w = sheet["w"].num, h = sheet["h"].num, t = sheet["t"].num;
    if (w > 0 && h > 0 && t > 0) {
      // the sheet the parts are cut from: z 0 to t, as the parts lie (their bottoms at z = 0), so they are in it
      const TDF_Label body = tool->AddShape(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), w, h, t).Shape(), false);
      named(body, sheet["name"].str + " stock");
      tool->AddComponent(assembly, body, TopLoc_Location());
    }
    for (const auto& placed : sheet["placed"].arr) {
      const int i = (int)placed["product"].num;
      require(i >= 0 && i < (int)labels.size(), "no such product");
      const TDF_Label c = tool->AddComponent(assembly, labels[i], TopLoc_Location(trsfOf(placed["m"]) * products[i].frame));
      if (placed.has("name")) named(c, placed["name"].str);
    }
    const TDF_Label c = tool->AddComponent(job, assembly, TopLoc_Location(trsfOf(sheet["at"])));
    named(c, sheet["name"].str);
  }
  tool->UpdateAssemblies();
  STEPCAFControl_Writer writer;
  writer.SetNameMode(true);
  writer.SetColorMode(true);
  require(writer.Transfer(doc, STEPControl_AsIs), "The parts can't be written as STEP.");
  std::ostringstream out;
  require(writer.WriteStream(out) == IFSelect_RetDone, "The STEP file can't be written.");
  written = out.str();
  products.clear();
  Out o; o.raw("{\"size\":").num((double)written.size()).raw("}"); return o.s.str();
}

std::string call(const char* text) {
  Parser p{text};
  const Json q = p.value();
  const std::string op = q["op"].str;
  if (op == "topology") return topology(q);
  if (op == "box") return box(q);
  if (op == "centroid") return centroid(q);
  if (op == "edgeMass") return edgeMass(q);
  if (op == "edges") return edgeData(q);
  if (op == "normals") return normals(q);
  if (op == "lineDistance") return lineDistance(q);
  if (op == "cut") return cut(q);
  if (op == "product") return product(q);
  if (op == "extrude") return extrude(q);
  if (op == "clearProducts") { products.clear(); written.clear(); return "null"; }
  if (op == "drop") { const int i = (int)q["s"].num; if (i >= 0 && i < (int)kept.size()) kept[i] = Kept(); return "null"; }
  throw std::runtime_error("unknown call " + op);
}

char* answer(const std::string& s) {
  char* out = (char*)std::malloc(s.size() + 1);
  std::memcpy(out, s.c_str(), s.size() + 1);
  return out;
}

std::string failure(const std::string& message) { Out o; o.raw("{\"error\":").text(message).raw("}"); return o.s.str(); }

template <class F> char* guarded(F f) {
  // OpenCascade's reports to the console: not wanted in a page
  static const bool quiet = (Message::DefaultMessenger()->RemovePrinters(STANDARD_TYPE(Message_PrinterOStream)), true);
  (void)quiet;
  try { return answer(f()); }
  catch (const Standard_Failure& e) { return answer(failure(std::string("OpenCascade: ") + (e.GetMessageString() ? e.GetMessageString() : "failure"))); }
  catch (const std::exception& e) { return answer(failure(e.what())); }
  catch (...) { return answer(failure("unknown failure")); }
}

}  // namespace

extern "C" {
char* nb_load(const char* bytes, size_t length) { return guarded([&] { return load(bytes, length); }); }
char* nb_call(const char* json) { return guarded([&] { return call(json); }); }
void nb_free(char* p) { std::free(p); }
char* nb_write(const char* json) { return guarded([&] { Parser p{json}; return writeJob(p.value()); }); }
const char* nb_bytes() { return written.data(); }
size_t nb_size() { return written.size(); }
}
