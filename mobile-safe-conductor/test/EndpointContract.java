package com.safe.logistic.conductor;
public class EndpointContract {
 public static void main(String[] args) throws Exception {
  String[][] paths={{"/acceso/login","/distribucion/acceso/login"},{"/acceso/logout","/distribucion/acceso/logout"},{"/safe/conductor/viajes","/distribucion/safe/conductor/viajes"},{"/safe/conductor/gps","/distribucion/safe/conductor/gps"},{"/safe/conductor/viajes/123/entregas","/distribucion/safe/conductor/viajes/123/entregas"}};
  for(String[] p:paths){java.net.URI uri=new java.net.URI(Api.BASE+p[0]);if(!uri.getPath().equals(p[1])||!uri.getScheme().equals("https")||!uri.getHost().equals("sec-backend-gg4j.onrender.com"))throw new AssertionError("Endpoint incorrecto: "+uri);}
  System.out.println("5 contratos de conexión Android verificados");
 }
}
