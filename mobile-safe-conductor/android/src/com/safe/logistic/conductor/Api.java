package com.safe.logistic.conductor;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.json.*;
final class Api {
 static final String BASE="https://sec-backend-gg4j.onrender.com/distribucion";
 static final class Failure extends Exception {final int status;Failure(int s,String m){super(m);status=s;}}
 static Object call(String method,String path,String token,JSONObject body) throws Exception {
  HttpURLConnection c=(HttpURLConnection)new URL(BASE+path).openConnection();
  c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(25000);c.setRequestMethod(method);c.setRequestProperty("Accept","application/json");
  if(!token.isEmpty())c.setRequestProperty("Authorization","Bearer "+token);
  try{if(body!=null){c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json; charset=utf-8");try(OutputStream o=c.getOutputStream()){o.write(body.toString().getBytes(StandardCharsets.UTF_8));}}
   int status=c.getResponseCode();InputStream stream=status>=200&&status<300?c.getInputStream():c.getErrorStream();ByteArrayOutputStream out=new ByteArrayOutputStream();if(stream!=null)try(InputStream in=stream){byte[] b=new byte[4096];int n;while((n=in.read(b))!=-1){out.write(b,0,n);if(out.size()>2097152)throw new IOException("Respuesta demasiado grande");}}
   Object result;try{result=new JSONTokener(new String(out.toByteArray(),StandardCharsets.UTF_8)).nextValue();}catch(Exception e){result=new JSONObject();}
   if(status<200||status>=300){String message=result instanceof JSONObject?((JSONObject)result).optString("error",((JSONObject)result).optString("message","No se pudo completar la operación")):"No se pudo completar la operación";throw new Failure(status,message);}
   if(!(result instanceof JSONObject)&&!(result instanceof JSONArray))throw new IOException("El servidor no devolvió datos válidos");return result;
  }finally{c.disconnect();}
 }
}
