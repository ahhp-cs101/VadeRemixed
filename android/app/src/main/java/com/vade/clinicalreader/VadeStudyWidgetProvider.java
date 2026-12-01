package com.vade.clinicalreader;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

/**
 * Minimal offline Android Home-Screen Widget for Vade.
 * Shows Today's picked clinical topic, textbook page range, and due FSRS flashcard count
 * for 1-tap launch between OR cases or ICU rounds.
 */
public class VadeStudyWidgetProvider extends AppWidgetProvider {

    public static final String PREFS_NAME = "vade_study_widget";
    public static final String KEY_TOPIC_TITLE = "topic_title";
    public static final String KEY_BOOK_SUBTITLE = "book_subtitle";
    public static final String KEY_DUE_COUNT = "due_count";
    public static final String KEY_STREAK_DAYS = "streak_days";

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            updateWidgetInstance(context, appWidgetManager, appWidgetId);
        }
    }

    public static void refreshAllWidgets(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        ComponentName component = new ComponentName(context, VadeStudyWidgetProvider.class);
        int[] ids = manager.getAppWidgetIds(component);
        if (ids != null && ids.length > 0) {
            for (int id : ids) {
                updateWidgetInstance(context, manager, id);
            }
        }
    }

    private static void updateWidgetInstance(
        Context context,
        AppWidgetManager appWidgetManager,
        int appWidgetId
    ) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String topicTitle = prefs.getString(KEY_TOPIC_TITLE, "Open Vade for Today's Read");
        String bookSubtitle = prefs.getString(KEY_BOOK_SUBTITLE, "Offline clinical textbook & recall");
        int dueCount = prefs.getInt(KEY_DUE_COUNT, 0);
        int streakDays = prefs.getInt(KEY_STREAK_DAYS, 0);

        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.vade_study_widget);
        views.setTextViewText(R.id.widget_topic_title, topicTitle);
        views.setTextViewText(R.id.widget_book_subtitle, bookSubtitle);

        String dueLabel = dueCount == 1 ? "1 card due" : dueCount + " cards due";
        if (streakDays > 0) {
            dueLabel = dueLabel + " · " + streakDays + "d streak";
        }
        views.setTextViewText(R.id.widget_due_badge, dueLabel);

        // Tap main card -> launch Today's Reading Desk
        Intent openTodayIntent = new Intent(context, MainActivity.class);
        openTodayIntent.putExtra("vade_launch_tab", "today");
        openTodayIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openTodayPending = PendingIntent.getActivity(
            context,
            1001,
            openTodayIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        views.setOnClickPendingIntent(R.id.widget_root, openTodayPending);

        // Tap due badge -> launch Review queue directly
        Intent openReviewIntent = new Intent(context, MainActivity.class);
        openReviewIntent.putExtra("vade_launch_tab", "review");
        openReviewIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openReviewPending = PendingIntent.getActivity(
            context,
            1002,
            openReviewIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        views.setOnClickPendingIntent(R.id.widget_due_badge, openReviewPending);

        appWidgetManager.updateAppWidget(appWidgetId, views);
    }
}
