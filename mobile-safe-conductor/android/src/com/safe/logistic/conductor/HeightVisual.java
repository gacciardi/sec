package com.safe.logistic.conductor;

import android.animation.*;
import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.lang.ref.WeakReference;

final class HeightVisual extends TextView {
 static final long DURATION_MS=6500;
 private static WeakReference<Activity> foreground=new WeakReference<>(null);
 private static WeakReference<HeightVisual> inApp=new WeakReference<>(null);
 private ValueAnimator pulse;
 HeightVisual(Context context,String text) {
  super(context);
  setGravity(Gravity.CENTER);setPadding(24,24,24,24);
  setTextColor(Color.WHITE);setTextSize(27);setBackgroundColor(0xff941d26);
  setText(text);setClickable(false);setFocusable(false);
  setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE);
 }
 @Override protected void onAttachedToWindow(){
  super.onAttachedToWindow();
  // Keep text steady. Slowly alternate two dark reds; never flash white or black.
  pulse=ValueAnimator.ofObject(new ArgbEvaluator(),0xff941d26,0xff611820);
  pulse.setDuration(950);
  pulse.setRepeatMode(ValueAnimator.REVERSE);pulse.setRepeatCount(5);
  pulse.setInterpolator(new AccelerateDecelerateInterpolator());
  pulse.addUpdateListener(a->setBackgroundColor((Integer)a.getAnimatedValue()));
  pulse.start();
 }
 @Override protected void onDetachedFromWindow(){
  if(pulse!=null){pulse.cancel();pulse=null;}
  super.onDetachedFromWindow();
 }
 static void resumed(Activity activity){foreground=new WeakReference<>(activity);}
 static void paused(Activity activity){
  if(foreground.get()==activity){foreground.clear();dismissLocal();}
 }
 static boolean showLocal(String text){
  Activity activity=foreground.get();
  if(activity==null||activity.isFinishing()||activity.isDestroyed())return false;
  View content=activity.findViewById(android.R.id.content);
  if(!(content instanceof ViewGroup))return false;
  dismissLocal();
  HeightVisual view=new HeightVisual(activity,text);
  ViewGroup root=(ViewGroup)content;
  root.addView(view,new FrameLayout.LayoutParams(-1,-1));inApp=new WeakReference<>(view);
  view.postDelayed(()->{if(inApp.get()==view)dismissLocal();},DURATION_MS);
  return true;
 }
 static void dismissLocal(){
  HeightVisual view=inApp.get();inApp.clear();
  if(view!=null&&view.getParent() instanceof ViewGroup)((ViewGroup)view.getParent()).removeView(view);
 }
}
