/**
 * Script tự động patch Native Android cho tính năng Báo Động Cháy Cuộc Gọi Đến (Messenger/Zalo CallStyle):
 * 1. Nâng cấp androidx.core:core lên 1.17.0 trong react-native-notify-kit để hỗ trợ NotificationCompat.CallStyle.
 * 2. Đổi AudioAttributes sang USAGE_NOTIFICATION_RINGTONE trong ChannelManager.java để phát qua luồng Nhạc chuông cuộc gọi.
 * 3. Tích hợp NotificationCompat.CallStyle.forIncomingCall (2 nút viên thuốc Đỏ DECLINE / Xanh ANSWER + Avatar) vào NotificationManager.java.
 * 4. Sửa lỗi FullScreenIntent khi không truyền mainComponent và bổ sung hàm triggerNativeFireEmergencyCall chạy trực tiếp từ Native.
 * 5. Bổ sung fallback NotificationManagerCompat.notify trong ForegroundService.java khi Android 14/15 chặn FGS từ nền.
 * 6. Dừng còi, ngắt rung và hủy ForegroundService ngay lập tức ở tầng Native trong ReceiverService.java & NotificationReceiverHandler.java.
 * 7. Hook trực tiếp FirebaseMessagingDelegate.kt của expo-notifications để kích hoạt cuộc gọi báo cháy ngay ở tầng Native (<10ms) khi app ở nền hoặc bị Kill.
 */

const fs = require('fs');
const path = require('path');

let patchMissCount = 0;

function patchFile(relativePath, patchName, transformFn, verifyMarker) {
  const fullPath = path.resolve(__dirname, relativePath);
  if (!fs.existsSync(fullPath)) {
    console.log(`[patch-notify-kit] Bo qua ${patchName} (file chua ton tai): ${relativePath}`);
    return;
  }
  const original = fs.readFileSync(fullPath, 'utf8');
  const updated = transformFn(original);
  if (updated !== original) {
    fs.writeFileSync(fullPath, updated, 'utf8');
    console.log(`[patch-notify-kit] DA PATCH THANH CONG: ${patchName}`);
  } else if (!verifyMarker || original.includes(verifyMarker)) {
    console.log(`[patch-notify-kit] Da duoc patch tu truoc: ${patchName}`);
  } else {
    patchMissCount += 1;
    console.warn(`[patch-notify-kit] CANH BAO PATCH MISS (khong tim thay pattern): ${patchName}`);
  }
}

// 1. Patch build.gradle của react-native-notify-kit để dùng androidx.core:core:1.17.0 (hỗ trợ NotificationCompat.CallStyle)
patchFile(
  '../node_modules/react-native-notify-kit/android/build.gradle',
  'react-native-notify-kit/android/build.gradle (androidx.core:1.17.0)',
  (content) => {
    return content.replace(
      /implementation\s+['"]androidx\.core:core:1\.6\.0['"]/g,
      "implementation 'androidx.core:core:1.17.0'"
    );
  },
  "androidx.core:core:1.17.0"
);

// 2. Patch ChannelManager.java sang USAGE_NOTIFICATION_RINGTONE
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/ChannelManager.java',
  'ChannelManager.java (USAGE_NOTIFICATION_RINGTONE)',
  (content) => {
    return content.replace(
      /AudioAttributes\.USAGE_NOTIFICATION\b/g,
      'AudioAttributes.USAGE_NOTIFICATION_RINGTONE'
    );
  },
  'AudioAttributes.USAGE_NOTIFICATION_RINGTONE'
);

// 3. Patch NotificationManager.java:
// - public class NotificationManager
// - Luôn đính kèm notification bundle & fullScreenLaunchId cho FullScreenIntent
// - Hỗ trợ NotificationCompat.CallStyle.forIncomingCall (2 nút Đỏ/Xanh kiểu Messenger/Zalo)
// - Fallback notify() nếu ForegroundService.start ném lỗi
// - Thêm hàm tĩnh triggerNativeFireEmergencyCall & quản lý Vibrator native
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/NotificationManager.java',
  'NotificationManager.java (CallStyle.forIncomingCall + Native Trigger + FullScreenIntent fix)',
  (content) => {
    let next = content;

    // 3.1. Chuyển class NotificationManager thành public class để gọi qua Reflection từ expo-notifications
    next = next.replace(
      /^class NotificationManager \{/m,
      'public class NotificationManager {'
    );

    // 3.2. Sửa lỗi FullScreenIntent luôn đi qua FullScreenNotificationActivity kể cả khi mainComponent == null
    const oldFullScreenBlock = `                        if (fullScreenActionBundle.getMainComponent() != null) {
                          launchIntent.putExtra(
                              "mainComponent", fullScreenActionBundle.getMainComponent());
                          launchIntent.putExtra("notification", notificationModel.toBundle());
                          launchIntent.putExtra(
                              NotificationPendingIntent.PENDING_INTENT_ID_INTENT_KEY,
                              InitialNotificationLedger.issueFullScreenLaunchId());
                          EventBus.postSticky(
                              new MainComponentEvent(fullScreenActionBundle.getMainComponent()));
                        }`;

    const newFullScreenBlock = `                        launchIntent.putExtra("notification", notificationModel.toBundle());
                        launchIntent.putExtra(
                            NotificationPendingIntent.PENDING_INTENT_ID_INTENT_KEY,
                            InitialNotificationLedger.issueFullScreenLaunchId());
                        if (fullScreenActionBundle.getMainComponent() != null) {
                          launchIntent.putExtra(
                              "mainComponent", fullScreenActionBundle.getMainComponent());
                          EventBus.postSticky(
                              new MainComponentEvent(fullScreenActionBundle.getMainComponent()));
                        }`;

    if (next.includes(oldFullScreenBlock)) {
      next = next.replace(oldFullScreenBlock, newFullScreenBlock);
    }

    // 3.2b. Nếu thiết bị đã cấp quyền SYSTEM_ALERT_WINDOW (Display over other apps), chủ động bung FullScreen ngay cả khi màn hình đang sáng
    const oldSetFullScreenLine = `                        builder.setFullScreenIntent(fullScreenPendingIntent, true);`;
    const newSetFullScreenLine = `                        builder.setFullScreenIntent(fullScreenPendingIntent, true);
                        if ("call".equals(androidModel.getCategory())
                            && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                            && android.provider.Settings.canDrawOverlays(getApplicationContext())) {
                          try {
                            fullScreenPendingIntent.send();
                          } catch (Exception ignored) {
                          }
                        }`;
    if (next.includes(oldSetFullScreenLine) && !next.includes('canDrawOverlays(getApplicationContext())')) {
      next = next.replace(oldSetFullScreenLine, newSetFullScreenLine);
    }

    // 3.3. Nâng cấp actionsContinuation để hiển thị NotificationCompat.CallStyle.forIncomingCall
    const oldActionsBlock = `                  for (NotificationAndroidActionModel actionBundle : actionBundles) {
                    PendingIntent pendingIntent = null;
                    int targetSdkVersion =
                        ContextHolder.getApplicationContext().getApplicationInfo().targetSdkVersion;
                    NotificationAndroidPressActionModel pressAction = actionBundle.getPressAction();
                    boolean shouldCreateLaunchActivityIntent =
                        NotificationPendingIntent.shouldCreateLaunchActivityIntent(pressAction);
                    if (targetSdkVersion >= Build.VERSION_CODES.S
                        && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                        && shouldCreateLaunchActivityIntent) {
                      pendingIntent =
                          NotificationPendingIntent.createIntent(
                              notificationModel.getHashCode(),
                              pressAction.toBundle(),
                              TYPE_ACTION_PRESS,
                              new String[] {"notification", "pressAction"},
                              notificationModel.toBundle(),
                              pressAction.toBundle());
                    } else {
                      pendingIntent =
                          ReceiverService.createIntent(
                              ACTION_PRESS_INTENT,
                              new String[] {"notification", "pressAction"},
                              notificationModel.toBundle(),
                              pressAction.toBundle());
                    }

                    String icon = actionBundle.getIcon();
                    Bitmap iconBitmap = null;

                    if (icon != null) {
                      try {
                        iconBitmap =
                            ResourceUtils.getImageBitmapFromUrl(actionBundle.getIcon())
                                .get(10, TimeUnit.SECONDS);
                      } catch (TimeoutException e) {
                        Logger.e(
                            TAG,
                            "Timeout occurred whilst trying to retrieve an action icon: " + icon,
                            e);
                      } catch (Exception e) {
                        Logger.e(
                            TAG,
                            "An error occurred whilst trying to retrieve an action icon: " + icon,
                            e);
                      }
                    }

                    IconCompat iconCompat = null;
                    if (iconBitmap != null) {
                      iconCompat = IconCompat.createWithAdaptiveBitmap(iconBitmap);
                    }

                    NotificationCompat.Action.Builder actionBuilder =
                        new NotificationCompat.Action.Builder(
                            iconCompat, TextUtils.fromHtml(actionBundle.getTitle()), pendingIntent);

                    RemoteInput remoteInput = actionBundle.getRemoteInput(actionBuilder);
                    if (remoteInput != null) {
                      actionBuilder.addRemoteInput(remoteInput);
                    }

                    builder.addAction(actionBuilder.build());
                  }`;

    const newActionsBlock = `                  ArrayList<PendingIntent> actionPendingIntents = new ArrayList<>();
                  ArrayList<NotificationCompat.Action> builtActions = new ArrayList<>();

                  for (NotificationAndroidActionModel actionBundle : actionBundles) {
                    PendingIntent pendingIntent = null;
                    int targetSdkVersion =
                        ContextHolder.getApplicationContext().getApplicationInfo().targetSdkVersion;
                    NotificationAndroidPressActionModel pressAction = actionBundle.getPressAction();
                    boolean shouldCreateLaunchActivityIntent =
                        NotificationPendingIntent.shouldCreateLaunchActivityIntent(pressAction);
                    if (targetSdkVersion >= Build.VERSION_CODES.S
                        && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                        && shouldCreateLaunchActivityIntent) {
                      pendingIntent =
                          NotificationPendingIntent.createIntent(
                              notificationModel.getHashCode(),
                              pressAction.toBundle(),
                              TYPE_ACTION_PRESS,
                              new String[] {"notification", "pressAction"},
                              notificationModel.toBundle(),
                              pressAction.toBundle());
                    } else {
                      pendingIntent =
                          ReceiverService.createIntent(
                              ACTION_PRESS_INTENT,
                              new String[] {"notification", "pressAction"},
                              notificationModel.toBundle(),
                              pressAction.toBundle());
                    }

                    actionPendingIntents.add(pendingIntent);

                    String icon = actionBundle.getIcon();
                    Bitmap iconBitmap = null;

                    if (icon != null) {
                      try {
                        iconBitmap =
                            ResourceUtils.getImageBitmapFromUrl(actionBundle.getIcon())
                                .get(10, TimeUnit.SECONDS);
                      } catch (TimeoutException e) {
                        Logger.e(
                            TAG,
                            "Timeout occurred whilst trying to retrieve an action icon: " + icon,
                            e);
                      } catch (Exception e) {
                        Logger.e(
                            TAG,
                            "An error occurred whilst trying to retrieve an action icon: " + icon,
                            e);
                      }
                    }

                    IconCompat iconCompat = null;
                    if (iconBitmap != null) {
                      iconCompat = IconCompat.createWithAdaptiveBitmap(iconBitmap);
                    }

                    NotificationCompat.Action.Builder actionBuilder =
                        new NotificationCompat.Action.Builder(
                            iconCompat, TextUtils.fromHtml(actionBundle.getTitle()), pendingIntent);

                    RemoteInput remoteInput = actionBundle.getRemoteInput(actionBuilder);
                    if (remoteInput != null) {
                      actionBuilder.addRemoteInput(remoteInput);
                    }

                    builtActions.add(actionBuilder.build());
                  }

                  if ("call".equals(androidModel.getCategory()) && actionPendingIntents.size() >= 2) {
                    try {
                      String callerName = notificationModel.getTitle();
                      if (callerName == null || callerName.trim().isEmpty()) {
                        callerName = "Kho Tổng GSP • ABC Pharmacy";
                      } else {
                        callerName = TextUtils.fromHtml(callerName).toString();
                      }
                      androidx.core.app.Person.Builder personBuilder =
                          new androidx.core.app.Person.Builder()
                              .setName(callerName)
                              .setImportant(true);
                      int appIconId = getApplicationContext().getApplicationInfo().icon;
                      if (appIconId != 0) {
                        personBuilder.setIcon(
                            IconCompat.createWithResource(getApplicationContext(), appIconId));
                      }
                      NotificationCompat.CallStyle callStyle =
                          NotificationCompat.CallStyle.forIncomingCall(
                              personBuilder.build(),
                              actionPendingIntents.get(0),
                              actionPendingIntents.get(1));
                      callStyle.setDeclineButtonColorHint(0xFFEF4444);
                      callStyle.setAnswerButtonColorHint(0xFF22C55E);
                      builder.setStyle(callStyle);
                    } catch (Exception e) {
                      Logger.e(TAG, "Failed to apply CallStyle, falling back to standard actions", e);
                      for (NotificationCompat.Action action : builtActions) {
                        builder.addAction(action);
                      }
                    }
                  } else {
                    for (NotificationCompat.Action action : builtActions) {
                      builder.addAction(action);
                    }
                  }`;

    if (next.includes(oldActionsBlock)) {
      next = next.replace(oldActionsBlock, newActionsBlock);
    }

    // 3.4. Fallback notify() nếu ForegroundService.start bị từ chối hoặc CallStyle bị OS từ chối
    const oldFgsStartBlock = `                if (androidBundle.getAsForegroundService()) {
                  Trace.beginSection("notifee:startForegroundService");
                  try {
                    ForegroundService.start(hashCode, notification, notificationModel.toBundle());
                  } finally {
                    Trace.endSection();
                  }
                }`;

    const prevFgsStartBlock = `                if (androidBundle.getAsForegroundService()) {
                  Trace.beginSection("notifee:startForegroundService");
                  try {
                    ForegroundService.start(hashCode, notification, notificationModel.toBundle());
                  } catch (RuntimeException fgsStartErr) {
                    Logger.w(TAG, "ForegroundService.start denied, falling back to notify()", fgsStartErr);
                    NotificationManagerCompat.from(getApplicationContext())
                        .notify(androidBundle.getTag(), hashCode, notification);
                  } finally {
                    Trace.endSection();
                  }
                }`;

    const newFgsStartBlock = `                if (androidBundle.getAsForegroundService()) {
                  Trace.beginSection("notifee:startForegroundService");
                  try {
                    ForegroundService.start(hashCode, notification, notificationModel.toBundle());
                  } catch (RuntimeException fgsStartErr) {
                    Logger.w(TAG, "ForegroundService.start denied, falling back to notify()", fgsStartErr);
                    notifyWithCallStyleFallback(
                        getApplicationContext(), androidBundle.getTag(), hashCode, notification);
                  } finally {
                    Trace.endSection();
                  }
                }`;

    if (next.includes(oldFgsStartBlock)) {
      next = next.replace(oldFgsStartBlock, newFgsStartBlock);
    } else if (next.includes(prevFgsStartBlock)) {
      next = next.replace(prevFgsStartBlock, newFgsStartBlock);
    }

    const oldDirectNotifyBlock = `                  NotificationManagerCompat.from(context)
                      .notify(androidBundle.getTag(), hashCode, notification);`;
    const newDirectNotifyBlock = `                  notifyWithCallStyleFallback(
                      context, androidBundle.getTag(), hashCode, notification);`;
    if (next.includes(oldDirectNotifyBlock)) {
      next = next.replace(oldDirectNotifyBlock, newDirectNotifyBlock);
    }

    // 3.5. Dừng rung phần cứng khi cancel notification fire_emergency_active_alert
    const oldCancelLine = `                      // Cancel a notification created with notifee
                      notificationManagerCompat.cancel(tag, id.hashCode());`;

    const newCancelLine = `                      // Cancel a notification created with notifee
                      notificationManagerCompat.cancel(tag, id.hashCode());
                      if (id != null && id.startsWith("fire_emergency_")) {
                        stopNativeEmergencyVibration(getApplicationContext());
                      }`;

    if (next.includes(oldCancelLine) && !next.includes('stopNativeEmergencyVibration(getApplicationContext())')) {
      next = next.replace(oldCancelLine, newCancelLine);
    }

    // 3.6. Bổ sung các hàm tĩnh notifyWithCallStyleFallback, cancelPreviousFireAlerts, startNativeEmergencyVibration, stopNativeEmergencyVibration, triggerNativeFireEmergencyCall
    if (!next.includes('sLastFireNotifId')) {
      next = next.replace(
        'public class NotificationManager {',
        'public class NotificationManager {\n  private static String sLastFireNotifId = null;\n'
      );
    }

    if (!next.includes('public static void notifyWithCallStyleFallback')) {
      const fallbackHelper = `
  public static void notifyWithCallStyleFallback(
      Context context, String tag, int id, Notification notification) {
    try {
      NotificationManagerCompat.from(context).notify(tag, id, notification);
    } catch (RuntimeException e) {
      Logger.w(TAG, "CallStyle notify() rejected by OS, retrying with standard high-priority template", e);
      try {
        if (notification != null && notification.extras != null) {
          notification.extras.remove("android.template");
          notification.extras.remove("android.callType");
          notification.extras.remove("android.callPerson");
          notification.extras.remove("android.answerIntent");
          notification.extras.remove("android.declineIntent");
        }
        NotificationManagerCompat.from(context).notify(tag, id, notification);
      } catch (RuntimeException fallbackErr) {
        Logger.e(TAG, "Fallback notify() also failed", fallbackErr);
      }
    }
  }
`;
      if (next.includes('public static void startNativeEmergencyVibration')) {
        next = next.replace(
          '  public static void startNativeEmergencyVibration',
          fallbackHelper + '\n  public static void startNativeEmergencyVibration'
        );
      }
    }

    if (!next.includes('public static void cancelPreviousFireAlerts')) {
      const cancelHelper = `
  public static void cancelPreviousFireAlerts(Context context) {
    try {
      if (context == null) return;
      NotificationManagerCompat nm = NotificationManagerCompat.from(context);
      nm.cancel(null, "fire_emergency_active_alert".hashCode());
      if (sLastFireNotifId != null) {
        nm.cancel(null, sLastFireNotifId.hashCode());
        sLastFireNotifId = null;
      }
    } catch (Exception ignored) {
    }
  }
`;
      if (next.includes('public static void startNativeEmergencyVibration')) {
        next = next.replace(
          '  public static void startNativeEmergencyVibration',
          cancelHelper + '\n  public static void startNativeEmergencyVibration'
        );
      }
    }

    if (!next.includes('triggerNativeFireEmergencyCall')) {
      const helperMethods = `
  public static void notifyWithCallStyleFallback(
      Context context, String tag, int id, Notification notification) {
    try {
      NotificationManagerCompat.from(context).notify(tag, id, notification);
    } catch (RuntimeException e) {
      Logger.w(TAG, "CallStyle notify() rejected by OS, retrying with standard high-priority template", e);
      try {
        if (notification != null && notification.extras != null) {
          notification.extras.remove("android.template");
          notification.extras.remove("android.callType");
          notification.extras.remove("android.callPerson");
          notification.extras.remove("android.answerIntent");
          notification.extras.remove("android.declineIntent");
        }
        NotificationManagerCompat.from(context).notify(tag, id, notification);
      } catch (RuntimeException fallbackErr) {
        Logger.e(TAG, "Fallback notify() also failed", fallbackErr);
      }
    }
  }

  public static void cancelPreviousFireAlerts(Context context) {
    try {
      if (context == null) return;
      NotificationManagerCompat nm = NotificationManagerCompat.from(context);
      nm.cancel(null, "fire_emergency_active_alert".hashCode());
      if (sLastFireNotifId != null) {
        nm.cancel(null, sLastFireNotifId.hashCode());
        sLastFireNotifId = null;
      }
    } catch (Exception ignored) {
    }
  }

  public static void startNativeEmergencyVibration(Context context) {
    try {
      if (context == null) return;
      android.os.Vibrator vibrator =
          (android.os.Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
      if (vibrator != null && vibrator.hasVibrator()) {
        long[] pattern = new long[] {0, 1000, 500, 1000, 500, 1000};
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vibrator.vibrate(android.os.VibrationEffect.createWaveform(pattern, 0));
        } else {
          vibrator.vibrate(pattern, 0);
        }
      }
    } catch (Exception e) {
      Logger.w(TAG, "Unable to start native emergency vibration", e);
    }
  }

  public static void stopNativeEmergencyVibration(Context context) {
    try {
      if (context == null) return;
      android.os.Vibrator vibrator =
          (android.os.Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
      if (vibrator != null) {
        vibrator.cancel();
      }
    } catch (Exception e) {
      Logger.w(TAG, "Unable to stop native emergency vibration", e);
    }
  }

  public static void triggerNativeFireEmergencyCall(
      Context context, java.util.Map<String, String> data) {
    try {
      if (context != null && ContextHolder.getApplicationContext() == null) {
        ContextHolder.setApplicationContext(context.getApplicationContext());
      }
      Context appContext =
          ContextHolder.getApplicationContext() != null
              ? ContextHolder.getApplicationContext()
              : context;
      if (appContext == null || data == null) return;

      String channelId = "fire_emergency_ring_v8";
      String title = data.get("alertTitle");
      if (title == null || title.isEmpty()) {
        title = data.get("title");
      }
      if (title == null || title.isEmpty()) {
        title = "BÁO ĐỘNG HỎA HOẠN KHO TỔNG";
      }

      String body = data.get("alertBody");
      if (body == null || body.isEmpty()) {
        body = data.get("body");
      }
      String deviceId =
          data.get("deviceId") != null ? data.get("deviceId") : "KHO-TONG-GSP";
      String stationName =
          data.get("stationName") != null && !data.get("stationName").isEmpty()
              ? data.get("stationName")
              : deviceId;
      String facilityName =
          data.get("facilityName") != null && !data.get("facilityName").isEmpty()
              ? data.get("facilityName")
              : "Kho Tổng GSP";
      String threshold =
          data.get("threshold") != null && !data.get("threshold").isEmpty()
              ? data.get("threshold")
              : "50.0";
      String temp = data.get("temp") != null ? data.get("temp") : "N/A";
      String isTest = data.get("isTest") != null ? data.get("isTest") : "false";
      if (body == null || body.isEmpty()) {
        body = "Nhiệt độ " + temp + "°C (≥ " + threshold + "°C) • " + stationName;
      }

      String alertId = data.get("alertId");
      if (alertId == null || alertId.isEmpty()) {
        alertId = String.valueOf(System.currentTimeMillis());
      }
      String notifId = "fire_emergency_" + alertId;

      Bundle channelBundle = new Bundle();
      channelBundle.putString("id", channelId);
      channelBundle.putString("name", "Báo Động Hỏa Hoạn Khẩn Cấp (Đổ Chuông)");
      channelBundle.putInt("importance", 4);
      channelBundle.putString("sound", "content://settings/system/ringtone");
      channelBundle.putBoolean("vibration", true);
      channelBundle.putBoolean("bypassDnd", true);
      channelBundle.putBoolean("lights", true);
      channelBundle.putString("lightColor", "#DC2626");
      channelBundle.putInt("visibility", 1);
      try {
        ChannelManager.createChannel(app.notifee.core.model.ChannelModel.fromBundle(channelBundle))
            .get(2, TimeUnit.SECONDS);
      } catch (Exception ignored) {
      }

      // Hủy triệt để notification cũ để Android OS luôn nhận diện đây là cuộc gọi mới và phát chuông đầy đủ
      try {
        cancelPreviousFireAlerts(appContext);
        ForegroundService.stop();
      } catch (Exception ignored) {
      }
      sLastFireNotifId = notifId;

      startNativeEmergencyVibration(appContext);

      Bundle notificationBundle = new Bundle();
      notificationBundle.putString("id", notifId);
      notificationBundle.putString("title", title);
      notificationBundle.putString("subtitle", facilityName + " • ABC Pharmacy");
      notificationBundle.putString("body", "Nhiệt độ " + temp + "°C (≥ " + threshold + "°C) • " + stationName);

      Bundle dataBundle = new Bundle();
      dataBundle.putString("type", "FIRE_EMERGENCY");
      dataBundle.putString("title", title);
      dataBundle.putString("body", body);
      dataBundle.putString("deviceId", deviceId);
      dataBundle.putString("stationName", stationName);
      dataBundle.putString("facilityName", facilityName);
      dataBundle.putString("threshold", threshold);
      dataBundle.putString("temp", temp);
      dataBundle.putString("isTest", isTest);
      dataBundle.putString("alertId", alertId);
      notificationBundle.putBundle("data", dataBundle);

      Bundle androidBundle = new Bundle();
      androidBundle.putString("channelId", channelId);
      androidBundle.putBoolean("lightUpScreen", true);
      androidBundle.putString("category", "call");
      androidBundle.putInt("importance", 4);
      androidBundle.putInt("visibility", 1);
      androidBundle.putBoolean("onlyAlertOnce", false);
      androidBundle.putBoolean("loopSound", true);
      androidBundle.putString("sound", "content://settings/system/ringtone");
      androidBundle.putBoolean("ongoing", true);
      androidBundle.putBoolean("autoCancel", false);
      androidBundle.putString("color", "#DC2626");
      androidBundle.putBoolean("asForegroundService", false);

      Bundle fullScreenAction = new Bundle();
      fullScreenAction.putString("id", "default");
      fullScreenAction.putString("launchActivity", "default");
      androidBundle.putBundle("fullScreenAction", fullScreenAction);

      Bundle pressAction = new Bundle();
      pressAction.putString("id", "default");
      pressAction.putString("launchActivity", "default");
      androidBundle.putBundle("pressAction", pressAction);

      ArrayList<Bundle> actions = new ArrayList<>();
      Bundle declineAction = new Bundle();
      declineAction.putString("title", "TẮT CÒI");
      Bundle declinePress = new Bundle();
      declinePress.putString("id", "stop_alarm");
      declineAction.putBundle("pressAction", declinePress);
      actions.add(declineAction);

      Bundle answerAction = new Bundle();
      answerAction.putString("title", "TIẾP NHẬN");
      Bundle answerPress = new Bundle();
      answerPress.putString("id", "answer_alarm");
      answerPress.putString("launchActivity", "default");
      answerAction.putBundle("pressAction", answerPress);
      actions.add(answerAction);

      androidBundle.putParcelableArrayList("actions", actions);
      notificationBundle.putBundle("android", androidBundle);

      app.notifee.core.utility.PowerManagerUtils.lightUpScreenIfNeeded(appContext);
      displayNotification(NotificationModel.fromBundle(notificationBundle), null)
          .get(5, TimeUnit.SECONDS);
    } catch (Exception e) {
      Logger.e(TAG, "Failed to triggerNativeFireEmergencyCall", e);
    }
  }
}
`;
      next = next.replace(/\}\s*$/, helperMethods);
    } else {
      // Nếu file đã có triggerNativeFireEmergencyCall, cập nhật lại logic dynamic ID và asForegroundService: false
      const oldCallStart = `      Bundle notificationBundle = new Bundle();
      notificationBundle.putString("id", "fire_emergency_active_alert");`;

      const newCallStart = `      String alertId = data.get("alertId");
      if (alertId == null || alertId.isEmpty()) {
        alertId = String.valueOf(System.currentTimeMillis());
      }
      String notifId = "fire_emergency_" + alertId;

      cancelPreviousFireAlerts(appContext);
      try {
        ForegroundService.stop();
      } catch (Exception ignored) {
      }
      sLastFireNotifId = notifId;

      Bundle notificationBundle = new Bundle();
      notificationBundle.putString("id", notifId);`;

      if (next.includes(oldCallStart)) {
        next = next.replace(oldCallStart, newCallStart);
      }

      const oldAndroidBundle = `      androidBundle.putBoolean("ongoing", true);
      androidBundle.putBoolean("autoCancel", false);
      androidBundle.putString("color", "#DC2626");
      androidBundle.putBoolean("asForegroundService", true);`;

      const newAndroidBundle = `      androidBundle.putBoolean("ongoing", true);
      androidBundle.putBoolean("autoCancel", false);
      androidBundle.putBoolean("onlyAlertOnce", false);
      androidBundle.putString("color", "#DC2626");
      androidBundle.putBoolean("asForegroundService", false);`;

      if (next.includes(oldAndroidBundle)) {
        next = next.replace(oldAndroidBundle, newAndroidBundle);
      }
    }

    if (next.includes('displayNotification(NotificationModel.fromBundle(notificationBundle), null);')) {
      next = next.replace(
        'displayNotification(NotificationModel.fromBundle(notificationBundle), null);',
        `app.notifee.core.utility.PowerManagerUtils.lightUpScreenIfNeeded(appContext);\n      displayNotification(NotificationModel.fromBundle(notificationBundle), null)\n          .get(5, TimeUnit.SECONDS);`
      );
    }

    if (next.includes('"ESP32S3_404CCA44C814"')) {
      next = next
        .replace('"ESP32S3_404CCA44C814"', '"KHO-TONG-GSP"')
        .replace('data.get("temp") != null ? data.get("temp") : "65.0"', 'data.get("temp") != null ? data.get("temp") : "N/A"');
    }

    return next;
  },
  'triggerNativeFireEmergencyCall'
);

// 4. Patch ForegroundService.java để fallback shortService (2048) + notify() và bảo vệ CallStyle trên Android 14/15
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/ForegroundService.java',
  'ForegroundService.java (Fallback shortService 2048 & notify on deniedInitialPromotion & CallStyle guard)',
  (content) => {
    let next = content;

    const oldStartFgTry = `                  try {
                    startForeground(hashCode, notification, foregroundServiceType);
                  } catch (RuntimeException e) {`;
    const prevStartFgTry = `                  try {
                    try {
                      startForeground(hashCode, notification, foregroundServiceType);
                    } catch (IllegalArgumentException callStyleErr) {
                      if (notification.extras != null) {
                        notification.extras.remove("android.template");
                        notification.extras.remove("android.callType");
                      }
                      startForeground(hashCode, notification, foregroundServiceType);
                    }
                  } catch (RuntimeException e) {`;
    const newStartFgTry = `                  try {
                    try {
                      try {
                        startForeground(hashCode, notification, foregroundServiceType);
                      } catch (RuntimeException fgsTypeErr) {
                        if (Build.VERSION.SDK_INT >= 34 && foregroundServiceType != 2048) {
                          foregroundServiceType = 2048; // ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE
                          startForeground(hashCode, notification, foregroundServiceType);
                        } else {
                          throw fgsTypeErr;
                        }
                      }
                    } catch (IllegalArgumentException callStyleErr) {
                      if (notification.extras != null) {
                        notification.extras.remove("android.template");
                        notification.extras.remove("android.callType");
                      }
                      startForeground(hashCode, notification, foregroundServiceType);
                    }
                  } catch (RuntimeException e) {`;
    if (next.includes(prevStartFgTry)) {
      next = next.replace(prevStartFgTry, newStartFgTry);
    } else if (next.includes(oldStartFgTry) && !next.includes('callStyleErr')) {
      next = next.replace(oldStartFgTry, newStartFgTry);
    }

    const oldUpdateNotify = `                } else {
                  NotificationManagerCompat.from(ContextHolder.getApplicationContext())
                      .notify(mCurrentHashCode, notification);
                }`;
    const newUpdateNotify = `                } else {
                  app.notifee.core.NotificationManager.notifyWithCallStyleFallback(
                      ContextHolder.getApplicationContext(), null, mCurrentHashCode, notification);
                }`;
    if (next.includes(oldUpdateNotify)) {
      next = next.replace(oldUpdateNotify, newUpdateNotify);
    }

    const prevDeniedBlock = `          if (deniedInitialPromotion != null) {
            try {
              NotificationManagerCompat.from(this)
                  .notify(notificationModel.getAndroid().getTag(), hashCode, notification);
            } catch (Exception ignored) {}`;
    const target = `          if (deniedInitialPromotion != null) {`;
    const replacement = `          if (deniedInitialPromotion != null) {
            try {
              app.notifee.core.NotificationManager.notifyWithCallStyleFallback(
                  this, notificationModel.getAndroid().getTag(), hashCode, notification);
            } catch (Exception ignored) {}`;
    if (next.includes(prevDeniedBlock)) {
      next = next.replace(prevDeniedBlock, replacement);
    } else if (next.includes(target) && !next.includes('notifyWithCallStyleFallback')) {
      next = next.replace(target, replacement);
    }
    return next;
  },
  'notifyWithCallStyleFallback'
);

// 5. Patch ReceiverService.java để tắt còi + hủy rung + dừng ForegroundService ngay ở tầng Native khi bấm nút DECLINE / ANSWER
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/ReceiverService.java',
  'ReceiverService.java (Immediate native stop on stop_alarm / answer_alarm)',
  (content) => {
    const prevPatched = `    if ("stop_alarm".equals(pressActionBundle.getId())
        || "decline_alarm".equals(pressActionBundle.getId())
        || "answer_alarm".equals(pressActionBundle.getId())) {
      NotificationManager.stopNativeEmergencyVibration(getApplicationContext());
      ForegroundService.stop();
      String notifId = notificationModel != null ? notificationModel.toBundle().getString("id") : null;
      if (notifId != null) {
        NotificationManagerCompat.from(getApplicationContext())
            .cancel(notificationAndroidModel.getTag(), notifId.hashCode());
      }
    }`;
    const target = `    EventBus.post(new NotificationEvent(TYPE_ACTION_PRESS, notificationModel, extras));`;
    const safeBlock = `    if ("stop_alarm".equals(pressActionBundle.getId())
        || "decline_alarm".equals(pressActionBundle.getId())
        || "answer_alarm".equals(pressActionBundle.getId())) {
      NotificationManager.stopNativeEmergencyVibration(getApplicationContext());
      ForegroundService.stop();
      NotificationManager.cancelPreviousFireAlerts(getApplicationContext());
      String notifId = notificationModel != null ? notificationModel.toBundle().getString("id") : null;
      if (notifId != null) {
        NotificationManagerCompat.from(getApplicationContext())
            .cancel(notificationAndroidModel.getTag(), notifId.hashCode());
      }
      NotificationManagerCompat.from(getApplicationContext())
          .cancel(null, "fire_emergency_active_alert".hashCode());
    }`;
    const replacement = `${target}\n\n${safeBlock}`;
    if (content.includes(prevPatched)) {
      return content.replace(prevPatched, safeBlock);
    }
    if (content.includes(target) && !content.includes('NotificationManager.stopNativeEmergencyVibration')) {
      return content.replace(target, replacement);
    }
    return content;
  },
  'stopNativeEmergencyVibration'
);

// 6. Patch NotificationReceiverHandler.java (Android 12+ Activity PendingIntent cho nút ANSWER)
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/NotificationReceiverHandler.java',
  'NotificationReceiverHandler.java (Immediate native stop on answer_alarm)',
  (content) => {
    const prevPatched = `    if ("stop_alarm".equals(pressActionBundle.getId())
        || "decline_alarm".equals(pressActionBundle.getId())
        || "answer_alarm".equals(pressActionBundle.getId())) {
      NotificationManager.stopNativeEmergencyVibration(context);
      ForegroundService.stop();
      String notifId = notificationModel != null ? notificationModel.toBundle().getString("id") : null;
      if (notifId != null) {
        NotificationManagerCompat.from(context)
            .cancel(notificationModel.getAndroid().getTag(), notifId.hashCode());
      }
    }`;
    const target = `    if (notificationModel.getAndroid().getAutoCancel()) {`;
    const safeBlock = `    if ("stop_alarm".equals(pressActionBundle.getId())
        || "decline_alarm".equals(pressActionBundle.getId())
        || "answer_alarm".equals(pressActionBundle.getId())) {
      NotificationManager.stopNativeEmergencyVibration(context);
      ForegroundService.stop();
      NotificationManager.cancelPreviousFireAlerts(context);
      String notifId = notificationModel != null ? notificationModel.toBundle().getString("id") : null;
      if (notifId != null) {
        NotificationManagerCompat.from(context)
            .cancel(notificationModel.getAndroid().getTag(), notifId.hashCode());
      }
      NotificationManagerCompat.from(context)
          .cancel(null, "fire_emergency_active_alert".hashCode());
    }`;
    const replacement = `${safeBlock}\n\n${target}`;
    if (content.includes(prevPatched)) {
      return content.replace(prevPatched, safeBlock);
    }
    if (content.includes(target) && !content.includes('NotificationManager.stopNativeEmergencyVibration')) {
      return content.replace(target, replacement);
    }
    return content;
  },
  'stopNativeEmergencyVibration'
);

// 7. Patch FirebaseMessagingDelegate.kt của expo-notifications để kích hoạt trực tiếp CallStyle từ tầng Native khi nhận FCM
patchFile(
  '../node_modules/expo-notifications/android/src/main/java/expo/modules/notifications/service/delegates/FirebaseMessagingDelegate.kt',
  'FirebaseMessagingDelegate.kt (Native FCM Fire Emergency Call trigger + early return)',
  (content) => {
    const prevPatched = `  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (remoteMessage.data["type"] == "FIRE_EMERGENCY" && !ExpoHandlingDelegate(context).isAppInForeground()) {
      try {
        val clazz = Class.forName("app.notifee.core.NotificationManager")
        val method = clazz.getMethod("triggerNativeFireEmergencyCall", Context::class.java, java.util.Map::class.java)
        method.invoke(null, context.applicationContext, remoteMessage.data)
        return
      } catch (e: Throwable) {
        android.util.Log.e("FireEmergencyFCM", "Failed to trigger native fire emergency call", e)
      }
    }`;
    const target = `  override fun onMessageReceived(remoteMessage: RemoteMessage) {`;
    const replacement = `  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (remoteMessage.data["type"] == "FIRE_EMERGENCY") {
      try {
        val clazz = Class.forName("app.notifee.core.NotificationManager")
        val method = clazz.getMethod("triggerNativeFireEmergencyCall", Context::class.java, java.util.Map::class.java)
        method.invoke(null, context.applicationContext, remoteMessage.data)
        return
      } catch (e: Throwable) {
        android.util.Log.e("FireEmergencyFCM", "Failed to trigger native fire emergency call", e)
      }
    }`;
    if (content.includes(prevPatched)) {
      return content.replace(prevPatched, replacement);
    }
    if (content.includes(target) && !content.includes('triggerNativeFireEmergencyCall')) {
      return content.replace(target, replacement);
    }
    return content;
  },
  'triggerNativeFireEmergencyCall'
);

// 8. Patch PowerManagerUtils.java để giữ WakeLock sáng màn hình 15s (đủ thời gian cho React Native cold-boot từ trạng thái Killed)
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/utility/PowerManagerUtils.java',
  'PowerManagerUtils.java (15s WakeLock for cold-boot FullScreen)',
  (content) => {
    return content
      .replace(/wl\.acquire\(3000L\);/g, 'wl.acquire(15000L);')
      .replace(/wl_cpu\.acquire\(3000L\);/g, 'wl_cpu.acquire(15000L);');
  },
  'wl.acquire(15000L);'
);

// 9. Patch FullScreenNotificationActivity.java để đảm bảo bật sáng và vượt màn hình khóa trên Android 8.1 -> 15
patchFile(
  '../node_modules/react-native-notify-kit/android/src/main/java/app/notifee/core/FullScreenNotificationActivity.java',
  'FullScreenNotificationActivity.java (setShowWhenLocked + setTurnScreenOn + requestDismissKeyguard)',
  (content) => {
    const target = `    getWindow()
        .addFlags(
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);`;
    const replacement = `    try {
      if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O_MR1) {
        setShowWhenLocked(true);
        setTurnScreenOn(true);
      }
      if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
        android.app.KeyguardManager km =
            (android.app.KeyguardManager) getSystemService(android.content.Context.KEYGUARD_SERVICE);
        if (km != null) {
          km.requestDismissKeyguard(this, null);
        }
      }
      if (getWindow() != null) {
        getWindow()
            .addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
      }
    } catch (Throwable ignored) {
    }`;
    if (content.includes(target) && !content.includes('requestDismissKeyguard')) {
      return content.replace(target, replacement);
    }
    return content;
  },
  'requestDismissKeyguard'
);

// 10. Patch react-native-reanimated Common/NativeView/CMakeLists.txt để chống lỗi Ninja Filename longer than 260 characters trên Windows
patchFile(
  '../node_modules/react-native-reanimated/Common/NativeView/CMakeLists.txt',
  'react-native-reanimated/Common/NativeView/CMakeLists.txt (CMAKE_OBJECT_PATH_MAX 210)',
  (content) => {
    if (content.includes('CMAKE_OBJECT_PATH_MAX 150')) {
      return content.replace('CMAKE_OBJECT_PATH_MAX 150', 'CMAKE_OBJECT_PATH_MAX 210');
    }
    if (!content.includes('CMAKE_OBJECT_PATH_MAX')) {
      return content.replace(
        'set(CMAKE_VERBOSE_MAKEFILE on)',
        'set(CMAKE_VERBOSE_MAKEFILE on)\nset(CMAKE_OBJECT_PATH_MAX 210)'
      );
    }
    return content;
  },
  'CMAKE_OBJECT_PATH_MAX 210'
);

// 11. Bổ sung rule giữ nguyên NotificationManager.triggerNativeFireEmergencyCall trước R8/ProGuard cho Release APK
patchFile(
  '../node_modules/react-native-notify-kit/android/proguard-rules.pro',
  'react-native-notify-kit/android/proguard-rules.pro (Keep FireEmergency reflection)',
  (content) => {
    const marker = 'triggerNativeFireEmergencyCall';
    if (content.includes(marker)) return content;
    return `${content.trimEnd()}\n\n# Keep native FCM fire emergency reflection target in R8 Release builds\n-keep class app.notifee.core.NotificationManager {\n  public static void triggerNativeFireEmergencyCall(android.content.Context, java.util.Map);\n  public static void stopNativeEmergencyVibration(android.content.Context);\n}\n`;
  },
  'triggerNativeFireEmergencyCall'
);

if (patchMissCount > 0 && (process.env.CI === 'true' || process.env.CI === '1')) {
  console.error(`[patch-notify-kit] LOI NGHIEM TRONG: Co ${patchMissCount} patch khong khop trong moi truong CI!`);
  process.exit(1);
}
