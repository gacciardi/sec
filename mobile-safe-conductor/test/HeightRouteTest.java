package com.safe.logistic.conductor;
import java.util.*;

class HeightRouteTest {
 static void check(boolean ok,String label){if(!ok)throw new AssertionError(label);}
 static String path(double... values){
  long lat=0,lon=0;StringBuilder s=new StringBuilder();
  for(int i=0;i<values.length;i+=2){
   long a=Math.round(values[i]*100000),b=Math.round(values[i+1]*100000);
   for(long raw:new long[]{a-lat,b-lon}){
    long n=(raw<0?~(raw<<1):raw<<1);
    while(n>=32){s.append((char)((n&31)+95));n>>=5;}s.append((char)(n+63));
   }
   lat=a;lon=b;
  }
  return s.toString();
 }
 public static void main(String[] args){
  String road=path(-35,-58,-34.8,-58);
  List<HeightRoute.Point> points=Arrays.asList(new HeightRoute.Point(-34.95,-58,4.10),
    new HeightRoute.Point(-34.949,-58,4.0),new HeightRoute.Point(-34.949,-58.001,2),
    new HeightRoute.Point(-34.90,-58,Double.NaN));
  HeightRoute route=new HeightRoute(road,points);
  check(route.zones.size()==2,"two sections, parallel road ignored");
  check(route.zones.get(0).height==4.0,"lowest reported height in group");
  check(route.zones.get(0).ids.size()==2,"two reports, one alert");
  check(route.next(route.locate(-35,-58,0,5).along,new HashSet<>())==null,"outside 5km");
  HeightRoute.Match match=route.locate(-34.994,-58,5,5);
  HeightRoute.Zone alert=route.next(match.along,new HashSet<>());
  check(alert!=null&&alert.start-match.along<5000,"advance warning from correct approach");
  check(route.next(match.along,alert.ids)==null,"does not repeat warned group");
  check(route.locate(-34.994,-58,180,5)==null,"no warning against traffic direction");
  check(route.locate(-34.994,-58.002,0,5)==null,"no warning off route");
  check(route.next(route.locate(-34.947,-58,0,5).along,new HashSet<>())==null,"already passed");
  check(route.zones.get(1).unknown,"retains unreported height");
  try{HeightRoute.decode("????~~~~");throw new AssertionError("invalid polyline");}catch(IllegalArgumentException ok){}
  HeightRoute recovered=new HeightRoute(road,Arrays.asList(
    new HeightRoute.Point(-34.9499,-58,4.3),new HeightRoute.Point(-34.9418,-58,4.0)));
  HeightRoute.Match late=recovered.locate(-34.9500,-58,0,5);
  check(recovered.zones.size()==2,"late GPS encounters two distinct segments");
  HeightRoute.Zone combined=recovered.nextNotice(late.along,new HashSet<>(),1275);
  check(combined.ids.size()==2&&combined.height==4.0,"one alert includes both restrictions within cooldown travel");
  check(recovered.nextNotice(late.along,combined.ids,1275)==null,"no repeated notification after combined notice");
  System.out.println("HeightRoute: 13 checks passed");
 }
}
