package com.safe.logistic.conductor;
import android.Manifest;
import android.app.*;
import android.os.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.location.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.*;

public final class GpsService extends Service implements LocationListener {
 private LocationManager locations;private String trip="",session="";private final AtomicBoolean sending=new AtomicBoolean(false);private long lastAttempt=0;private final ExecutorService io=Executors.newSingleThreadExecutor();private Handler handler;private boolean stopped=false;
 private final Runnable check=new Runnable(){public void run(){if(stopped)return;io.execute(()->{try{JSONObject data=(JSONObject)Api.call("GET","/safe/conductor/viajes/"+trip+"/entregas",session,null);JSONObject v=data.getJSONObject("viaje");if(!"EN_VIAJE".equals(v.optString("estado"))||!"CELULAR".equals(v.optString("fuente")))stopSelf();}catch(Api.Failure e){if(e.status==401||e.status==403||e.status==404)stopSelf();}catch(Exception ignored){}});handler.postDelayed(this,60000);}};
 @Override public IBinder onBind(Intent i){return null;}
 @Override public void onCreate(){super.onCreate();handler=new Handler(getMainLooper());locations=(LocationManager)getSystemService(LOCATION_SERVICE);NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);nm.createNotificationChannel(new NotificationChannel("safe-gps","Seguimiento del viaje",NotificationManager.IMPORTANCE_LOW));}
 private void notice(String message){Intent open=new Intent(this,MainActivity.class);PendingIntent pi=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,GpsService.class).setAction("STOP"),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);Notification n=new Notification.Builder(this,"safe-gps").setSmallIcon(getResources().getIdentifier("icon","drawable",getPackageName())).setContentTitle("Safe · GPS del celular").setContentText(message).setContentIntent(pi).setOngoing(true).addAction(new Notification.Action.Builder(null,"Detener GPS",stop).build()).build();startForeground(41,n);}
 @Override public int onStartCommand(Intent intent,int flags,int id){if(intent==null||"STOP".equals(intent.getAction())){stopSelf();return START_NOT_STICKY;}String selected=intent.getStringExtra("viaje");if(selected==null||!selected.matches("[a-fA-F0-9-]{36}")){stopSelf();return START_NOT_STICKY;}if(!trip.isEmpty()&&!trip.equals(selected)){stopSelf();return START_NOT_STICKY;}trip=selected;session=Session.token(this);if(session.isEmpty()){stopSelf();return START_NOT_STICKY;}
  if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED&&checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)!=PackageManager.PERMISSION_GRANTED){stopSelf();return START_NOT_STICKY;}
  try{notice("Esperando una ubicación actual del teléfono");locations.removeUpdates(this);boolean enabled=false;for(String provider:new String[]{LocationManager.GPS_PROVIDER,LocationManager.NETWORK_PROVIDER})if(locations.isProviderEnabled(provider)){locations.requestLocationUpdates(provider,15000,5,this);enabled=true;}if(!enabled)notice("Activá la ubicación del teléfono para reportar");handler.removeCallbacks(check);handler.post(check);}catch(Exception e){stopSelf();}return START_NOT_STICKY;
 }
 @Override public void onLocationChanged(Location l){long age=SystemClock.elapsedRealtimeNanos()-l.getElapsedRealtimeNanos(),now=SystemClock.elapsedRealtime();if(stopped||age<0||age>60000000000L||!l.hasAccuracy()||l.getAccuracy()>100||now-lastAttempt<25000||!sending.compareAndSet(false,true))return;lastAttempt=now;String current=Session.token(this);if(current.isEmpty()||!current.equals(session)){sending.set(false);stopSelf();return;}
  io.execute(()->{try{JSONObject b=new JSONObject().put("viaje_id",trip).put("latitud",l.getLatitude()).put("longitud",l.getLongitude()).put("precision_metros",l.getAccuracy());Api.call("POST","/safe/conductor/gps",session,b);if(!stopped)handler.post(()->{if(!stopped)notice("Ubicación enviada · "+new java.text.SimpleDateFormat("HH:mm",java.util.Locale.getDefault()).format(new java.util.Date()));});}catch(Api.Failure e){if(e.status==401||e.status==403||e.status==409)stopSelf();else if(!stopped)handler.post(()->{if(!stopped)notice("No se pudo enviar. Se reintentará con una ubicación nueva.");});}catch(Exception e){if(!stopped)handler.post(()->{if(!stopped)notice("Sin conexión. Se enviará una ubicación nueva al recuperar señal.");});}finally{sending.set(false);}});
 }
 @Override public void onProviderDisabled(String provider){notice("Revisá que la ubicación del teléfono esté activada");}
 @Override public void onProviderEnabled(String provider){}
 @Override public void onStatusChanged(String p,int status,Bundle b){}
 @Override public void onDestroy(){stopped=true;if(handler!=null)handler.removeCallbacksAndMessages(null);if(locations!=null)locations.removeUpdates(this);io.shutdownNow();stopForeground(true);super.onDestroy();}
}
