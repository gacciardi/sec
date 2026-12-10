package com.safe.logistic.conductor;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.location.*;
import android.os.*;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.view.*;
import android.widget.TextView;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

public final class HeightService extends Service implements LocationListener {
 static final String TITLE="Posible limitación de altura";
 static final String CHANNEL="safe-altura-v2", WATCH="safe-altura-control";
 private static final String CATALOG="https://sec-supervisor.onrender.com/assets/datos/safe-alturas-ar.json";
 private final Handler main=new Handler(Looper.getMainLooper());
 private final ExecutorService io=Executors.newSingleThreadExecutor();
 private final ExecutorService network=Executors.newSingleThreadExecutor();
 private final Set<Integer> warned=new HashSet<>();
 private final ArrayDeque<JSONObject> outbox=new ArrayDeque<>();
 private NotificationManager notifications;private LocationManager gps;private TextToSpeech voice;
 private WindowManager windows;private TextView overlay;
 private String trip="",token="",geometry="",state="";
 private HeightRoute route;private List<HeightRoute.Point> catalog;
 private long lastFix=0,lastWarn=-60000,lastNotice;private int revision;
 private boolean speechReady,checking,closed;
 static String activeTrip="";
 private final Runnable tick=new Runnable(){public void run(){
  if(closed)return;
  if(route!=null&&SystemClock.elapsedRealtime()-lastFix>23000)notice("Sin GPS preciso reciente. No dependas de las alertas.");
  main.postDelayed(this,12000);
 }};
 private final Runnable poll=new Runnable(){public void run(){if(!closed){sync();main.postDelayed(this,20000);}}};
 @Override public IBinder onBind(Intent i){return null;}
 @Override public void onCreate(){
  super.onCreate();
  gps=getSystemService(LocationManager.class);windows=getSystemService(WindowManager.class);
  notifications=getSystemService(NotificationManager.class);
  notifications.createNotificationChannel(new NotificationChannel(WATCH,"Estado del control de altura",NotificationManager.IMPORTANCE_LOW));
  NotificationChannel alerts=new NotificationChannel(CHANNEL,"Avisos de limitación de altura",NotificationManager.IMPORTANCE_HIGH);
  alerts.setDescription("Voz y vibración del aviso de altura, incluso con el teléfono bloqueado");
  alerts.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
  alerts.setSound(null,null); // Voice is spoken separately; do not play a competing sound.
  alerts.setVibrationPattern(new long[]{0,350,170,350,170,500});
  alerts.enableVibration(true);
  notifications.createNotificationChannel(alerts);
  voice=new TextToSpeech(this,result->{if(result==TextToSpeech.SUCCESS&&!closed&&voice!=null)
    speechReady=voice.setLanguage(new Locale("es","AR"))>=TextToSpeech.LANG_AVAILABLE;});
 }
 private Notification.Builder notification(String channel,String title,String text){
  PendingIntent open=PendingIntent.getActivity(this,50,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
  return new Notification.Builder(this,channel).setSmallIcon(getResources().getIdentifier("icon","drawable",getPackageName()))
    .setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open);
 }
 private void notice(String status){
  if(closed||status.equals(state))return;state=status;lastNotice=SystemClock.elapsedRealtime();
  PendingIntent end=PendingIntent.getService(this,51,new Intent(this,HeightService.class).setAction("STOP"),PendingIntent.FLAG_IMMUTABLE);
  startForeground(51,notification(WATCH,"Safe · Control de altura",status).setOngoing(true)
    .addAction(new Notification.Action.Builder(null,"Detener avisos",end).build()).build());
 }
 private void removeOverlay(){if(overlay!=null){try{windows.removeViewImmediate(overlay);}catch(Exception ignored){}overlay=null;}}
 private void warn(HeightRoute.Zone zone,double metres){
  int rounded=(int)Math.max(100,Math.round(metres/100)*100);
  // Avoid claiming there are 100 m remaining when the fix is already close.
  String nearby=metres<150?"muy cerca":String.format(new Locale("es","AR"),"a %.1f km",rounded/1000.0);
  String height=Double.isFinite(zone.height)?String.format(new Locale("es","AR")," Mínima informada en el tramo: %.2f m.",zone.height):" Altura no informada.";
  String msg=nearby.substring(0,1).toUpperCase(Locale.ROOT)+nearby.substring(1)+" por el recorrido de Safe."+height+" Verificá la señalización. No confirma el paso.";
  Notification lockscreen=notification(CHANNEL,TITLE,"Verificá la señalización.")
    .setVisibility(Notification.VISIBILITY_PUBLIC).build();
  notifications.notify(52,notification(CHANNEL,TITLE,msg)
    .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(lockscreen).setTimeoutAfter(90000).build());
  if(speechReady)voice.speak("Atención. Posible limitación de altura "+nearby+". Verificá la señalización.",TextToSpeech.QUEUE_FLUSH,null,"altura");
  showVisual("ATENCIÓN\n"+TITLE+"\n\n"+msg);
  try{
   if(outbox.size()>=16)outbox.remove();
   outbox.add(new JSONObject().put("aviso_id",UUID.randomUUID().toString()).put("registrado_ms",System.currentTimeMillis())
      .put("distancia_m",Math.max(0,Math.min(5000,(int)Math.round(metres))))
      .put("altura_m",Double.isFinite(zone.height)?zone.height:JSONObject.NULL));
   sync();
  }catch(JSONException ignored){}
 }
 private void showVisual(String message){
  removeOverlay();
  if(!getSystemService(PowerManager.class).isInteractive()||
    getSystemService(KeyguardManager.class).isKeyguardLocked()||HeightVisual.showLocal(message))return;
  if(!Settings.canDrawOverlays(this))return;
  HeightVisual v=new HeightVisual(this,message);
  WindowManager.LayoutParams p=new WindowManager.LayoutParams(-1,-1,WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
   WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE|WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE|WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,PixelFormat.TRANSLUCENT);
  p.alpha=0.76f;
  try{windows.addView(v,p);overlay=v;main.postDelayed(()->{if(overlay==v)removeOverlay();},HeightVisual.DURATION_MS);}catch(RuntimeException ignored){}
 }
 @Override public int onStartCommand(Intent i,int flags,int id){
  if(i==null||"STOP".equals(i.getAction())){stopSelf();return START_NOT_STICKY;}
  String next=i.getStringExtra("viaje"),poly=i.getStringExtra("trazado"),t=Session.token(this);
  if(next==null||!next.matches("[a-fA-F0-9-]{36}")||t.isEmpty()||poly==null||poly.length()<4||poly.length()>300000||
    checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)!=android.content.pm.PackageManager.PERMISSION_GRANTED){stopSelf();return START_NOT_STICKY;}
  if(!trip.isEmpty()&&!trip.equals(next)){warned.clear();outbox.clear();lastWarn=-60000;removeOverlay();}
  if(next.equals(trip)&&poly.equals(geometry)&&token.equals(t))return START_NOT_STICKY;
  trip=next;activeTrip=next;token=t;geometry=poly;route=null;int rev=++revision;
  try{
   notice("Preparando alertas para el recorrido de Safe…");
   gps.removeUpdates(this);
   gps.requestLocationUpdates(LocationManager.GPS_PROVIDER,2500,0,this);
  }catch(RuntimeException e){stopSelf();return START_NOT_STICKY;}
  io.execute(()->{
   try{
    if(catalog==null)catalog=loadCatalog();
    HeightRoute prepared=new HeightRoute(poly,catalog);
    main.post(()->{if(!closed&&rev==revision){route=prepared;notice("Esperando GPS preciso. Solo se controla el recorrido de Safe.");}});
   }catch(Exception e){main.post(()->{if(!closed&&rev==revision)notice("Catálogo o recorrido no disponible. No se pueden emitir alertas.");});}
  });
  main.removeCallbacks(tick);main.postDelayed(tick,12000);
  main.removeCallbacks(poll);main.post(poll);
  return START_NOT_STICKY;
 }
 @Override public void onLocationChanged(Location l){
  if(closed||route==null)return;
  if(!token.equals(Session.token(this))){stopSelf();return;}
  long age=SystemClock.elapsedRealtimeNanos()-l.getElapsedRealtimeNanos(),now=SystemClock.elapsedRealtime();
  if(age<0||age>12000000000L||!l.hasAccuracy()||l.getAccuracy()>35)return;
  lastFix=now;
  if(!l.hasBearing()||!l.hasSpeed()||l.getSpeed()<1.2f){if(now-lastNotice>15000)notice("Esperando movimiento para confirmar el sentido.");return;}
  HeightRoute.Match m=route.locate(l.getLatitude(),l.getLongitude(),l.getBearing(),l.getAccuracy());
  if(m==null){notice("Fuera del trazado de Safe o sentido incierto. Actualizá el recorrido al detenerte.");return;}
  notice("Control activo sobre el recorrido de Safe. No valida el paso.");
  if(now-lastWarn<45000)return;
  HeightRoute.Zone zone=route.nextNotice(m.along,warned,Math.min(1800,45.0*l.getSpeed()+150));
  if(zone!=null){warned.addAll(zone.ids);lastWarn=now;warn(zone,zone.start-m.along);}
 }
 @Override public void onProviderDisabled(String p){notice("GPS desactivado. No se pueden emitir alertas.");}
 @Override public void onProviderEnabled(String p){}
 @Override public void onStatusChanged(String p,int status,Bundle b){}
 private void sync(){
  if(closed||checking||trip.isEmpty())return;
  final String id=trip,t=token;
  if(!t.equals(Session.token(this))){stopSelf();return;}
  long now=System.currentTimeMillis();
  while(!outbox.isEmpty()&&now-outbox.peek().optLong("registrado_ms")>120000)outbox.remove();
  JSONObject event=outbox.peek();checking=true;
  network.execute(()->{
   boolean accepted=false,end=false;
   try{
    if(event!=null){
     try{Api.call("POST","/safe/conductor/viajes/"+id+"/alertas-altura",t,event);accepted=true;}
     catch(Api.Failure e){if(e.status==400)accepted=true;else if(e.status!=404)throw e;}
    }
    JSONObject data=(JSONObject)Api.call("GET","/safe/conductor/viajes/"+id+"/entregas",t,null);
    end=!"EN_VIAJE".equals(data.getJSONObject("viaje").optString("estado"));
   }catch(Api.Failure e){end=e.status==401||e.status==403||e.status==409||(event==null&&e.status==404);}
    catch(Exception ignored){}
   final boolean done=accepted,stop=end;
   main.post(()->{checking=false;if(closed||!id.equals(trip))return;
    if(done&&outbox.peek()==event)outbox.remove();
    if(stop)stopSelf();
   });
  });
 }
 private List<HeightRoute.Point> loadCatalog()throws Exception {
  URL u=new URL(CATALOG);
  try{
   HttpURLConnection c=(HttpURLConnection)u.openConnection();
   c.setInstanceFollowRedirects(false);c.setConnectTimeout(3500);c.setReadTimeout(3500);
   try{
    if(c.getResponseCode()==200)try(InputStream in=c.getInputStream()){
     String raw=read(in);List<HeightRoute.Point> parsed=parse(raw);
     getSharedPreferences("height-catalog",MODE_PRIVATE).edit().putString("snapshot",raw).apply();return parsed;
    }
   }finally{c.disconnect();}
  }catch(Exception ignored){}
  try{return parse(getSharedPreferences("height-catalog",MODE_PRIVATE).getString("snapshot",""));}catch(Exception ignored){}
  try(InputStream in=getAssets().open("alturas-ar.json")){return parse(read(in));}
 }
 private String read(InputStream in)throws Exception{
  ByteArrayOutputStream b=new ByteArrayOutputStream();
  byte[] chunk=new byte[4096];int n;
  while((n=in.read(chunk))!=-1){if(b.size()+n>500000)throw new IOException("Catálogo demasiado grande");b.write(chunk,0,n);}
  return new String(b.toByteArray(),StandardCharsets.UTF_8);
 }
 private List<HeightRoute.Point> parse(String raw)throws Exception{
  JSONObject data=new JSONObject(raw);
  LocalDate date=LocalDate.parse(data.getString("actualizado")),now=LocalDate.now(ZoneOffset.UTC);
  if(date.isAfter(now.plusDays(1))||date.isBefore(now.minusDays(30)))throw new IOException("Catálogo vencido");
  JSONArray points=data.getJSONArray("puntos");
  if(points.length()==0||points.length()>16000)throw new IOException("Catálogo inválido");
  List<HeightRoute.Point> result=new ArrayList<>();
  for(int i=0;i<points.length();i++){
   JSONArray p=points.getJSONArray(i);
   double lat=p.getDouble(0),lon=p.getDouble(1),height=p.optDouble(2);
   if(!Double.isFinite(lat)||!Double.isFinite(lon)||lat< -56||lat> -21||lon< -74||lon> -53)continue;
   result.add(new HeightRoute.Point(lat,lon,height>0&&height<=15?height:Double.NaN));
  }
  if(result.isEmpty())throw new IOException("Catálogo inválido");
  return result;
 }
 @Override public void onDestroy(){
  closed=true;activeTrip="";main.removeCallbacksAndMessages(null);gps.removeUpdates(this);removeOverlay();HeightVisual.dismissLocal();
  if(voice!=null){voice.stop();voice.shutdown();}
  io.shutdownNow();network.shutdownNow();notifications.cancel(52);stopForeground(true);super.onDestroy();
 }
}
