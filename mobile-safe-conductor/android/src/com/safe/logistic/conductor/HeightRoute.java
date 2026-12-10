package com.safe.logistic.conductor;

import java.util.*;

/** Advisory map match, not confirmation of a restriction or clearance. */
final class HeightRoute {
 static final double ADVANCE = 5000, GROUP = 250, DEG = 111195;
 static final class Point {
  final double lat, lon, height;
  Point(double lat, double lon, double height) { this.lat=lat; this.lon=lon; this.height=height; }
 }
 static final class Match {
  final double along, offset;
  Match(double along,double offset) {this.along=along;this.offset=offset;}
 }
 static final class Zone {
  final double start, end, height;
  final Set<Integer> ids;
  final boolean unknown;
  Zone(double start,double end,double height,Set<Integer> ids,boolean unknown) {
   this.start=start;this.end=end;this.height=height;this.ids=ids;this.unknown=unknown;
  }
 }
 private static final class Segment {
  final Point a,b;
  final double start,len,dx,dy,scale,bearing;
  Segment(Point a,Point b,double start){
   this.a=a;this.b=b;this.start=start;
   scale=DEG*Math.cos(Math.toRadians((a.lat+b.lat)/2));
   dx=(b.lon-a.lon)*scale;dy=(b.lat-a.lat)*DEG;len=Math.hypot(dx,dy);
   bearing=(Math.toDegrees(Math.atan2(dx,dy))+360)%360;
  }
  Match project(Point p) {
   double x=(p.lon-a.lon)*scale,y=(p.lat-a.lat)*DEG;
   double t=Math.max(0,Math.min(1,(x*dx+y*dy)/(len*len)));
   return new Match(start+t*len,Math.hypot(x-t*dx,y-t*dy));
  }
  boolean near(Point p,double tolerance) {
   double x=tolerance/Math.max(1,scale),y=tolerance/DEG;
   return p.lat>=Math.min(a.lat,b.lat)-y && p.lat<=Math.max(a.lat,b.lat)+y
      && p.lon>=Math.min(a.lon,b.lon)-x && p.lon<=Math.max(a.lon,b.lon)+x;
  }
 }
 private final List<Segment> segments=new ArrayList<>();
 final List<Zone> zones=new ArrayList<>();
 HeightRoute(String poly,List<Point> points) {
  List<Point> path=decode(poly);
  double along=0;
  for(int i=1;i<path.size();i++){
   Segment s=new Segment(path.get(i-1),path.get(i),along);
   if(s.len<0.05)continue;
   segments.add(s);along+=s.len;
  }
  if(segments.isEmpty())throw new IllegalArgumentException("Sin trazado");
  List<Zone> candidates=new ArrayList<>();
  for(int i=0;i<points.size();i++){
   Point p=points.get(i); Match best=null;
   for(Segment s:segments)if(s.near(p,30)){
    Match m=s.project(p);
    if(m.offset<=30&&(best==null||m.offset<best.offset))best=m;
   }
   if(best!=null)candidates.add(new Zone(best.along,best.along,p.height,Collections.singleton(i),!Double.isFinite(p.height)));
  }
  candidates.sort(Comparator.comparingDouble(z->z.start));
  for(int i=0;i<candidates.size();){
   Zone first=candidates.get(i++);double end=first.start,height=first.height;
   boolean unknown=first.unknown;Set<Integer> ids=new HashSet<>(first.ids);
   while(i<candidates.size()&&candidates.get(i).start-first.start<=GROUP){
    Zone z=candidates.get(i++);end=z.start;
    if(Double.isFinite(z.height)&&(!Double.isFinite(height)||z.height<height))height=z.height;
    unknown|=z.unknown;ids.addAll(z.ids);
   }
   zones.add(new Zone(first.start,end,height,ids,unknown));
  }
 }
 Match locate(double lat,double lon,double bearing,double accuracy){
  Point p=new Point(lat,lon,Double.NaN);Match best=null;boolean ambiguous=false;
  double limit=Math.min(45,Math.max(18,accuracy+12));
  for(Segment s:segments){
   if(Math.abs((s.bearing-bearing+540)%360-180)>60||!s.near(p,limit))continue;
   Match m=s.project(p);
   if(m.offset<=limit){
    if(best==null||m.offset<best.offset-5){best=m;ambiguous=false;}
    else if(Math.abs(m.offset-best.offset)<=5&&Math.abs(m.along-best.along)>150)ambiguous=true;
   }
  }
  return ambiguous?null:best;
 }
 Zone next(double along,Set<Integer> warned){
  for(Zone z:zones)if(z.start>=along&&z.start-along<=ADVANCE&&Collections.disjoint(z.ids,warned))return z;
  return null;
 }
 // Merge nearby candidates into the same notice when GPS resumes late.
 Zone nextNotice(double along,Set<Integer> warned,double span){
  Zone first=next(along,warned);
  if(first==null)return null;
  Set<Integer> ids=new HashSet<>(first.ids);
  double end=first.end,height=first.height;boolean unknown=first.unknown;
  for(Zone z:zones){
   if(z.start<=first.start||z.start-first.start>span||z.start-along>ADVANCE||!Collections.disjoint(z.ids,warned))continue;
   ids.addAll(z.ids);end=Math.max(end,z.end);unknown|=z.unknown;
   if(Double.isFinite(z.height)&&(!Double.isFinite(height)||z.height<height))height=z.height;
  }
  return new Zone(first.start,end,height,ids,unknown);
 }
 static List<Point> decode(String value) {
  if(value==null||value.length()<4||value.length()>300000)throw new IllegalArgumentException("Trazado inválido");
  List<Point> points=new ArrayList<>();int[] at={0};long lat=0,lon=0;
  while(at[0]<value.length()){
   lat+=part(value,at);lon+=part(value,at);
   if(Math.abs(lat)>9000000||Math.abs(lon)>18000000)throw new IllegalArgumentException("Coordenada inválida");
   points.add(new Point(lat/100000.0,lon/100000.0,Double.NaN));
  }
  return points;
 }
 private static long part(String v,int[] at){
  long sum=0;
  for(int shift=0;shift<=30&&at[0]<v.length();shift+=5){
   int c=v.charAt(at[0]++)-63;
   if(c<0||c>63)break;
   sum|=(long)(c&31)<<shift;
   if(c<32)return (sum&1)!=0?~(sum>>1):sum>>1;
  }
  throw new IllegalArgumentException("Trazado incompleto");
 }
}
