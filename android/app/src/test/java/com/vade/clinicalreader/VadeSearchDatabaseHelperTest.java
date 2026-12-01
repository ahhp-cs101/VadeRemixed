package com.vade.clinicalreader;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;

import androidx.test.core.app.ApplicationProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * JVM / Robolectric unit tests for {@link VadeSearchDatabaseHelper}.
 *
 * Covers:
 * - vocab_terms.df consistency on initial upsert, repeated page re-upsert (no df inflation),
 *   page vocabulary replacement (removed terms decremented & pruned), and removeBook cleanup.
 * - FTS5 default path and FTS4 fallback path (index creation, BM25/FTS search, reference filtering,
 *   and removeBook FTS cleanup).
 * - Delta page tracking via getBookPageNumbers and clinical fact / concept lookup cleanup.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class VadeSearchDatabaseHelperTest {

    private Context context;
    private String dbName;
    private VadeSearchDatabaseHelper helper;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        dbName = "vade_search_test_" + UUID.randomUUID() + ".db";
        helper = new VadeSearchDatabaseHelper(context, dbName, false);
    }

    @After
    public void tearDown() {
        if (helper != null) {
            helper.close();
        }
        if (context != null && dbName != null) {
            context.deleteDatabase(dbName);
        }
    }

    private static JSONObject makePage(
        int pageNumber,
        String rawText,
        String canonicalText,
        String headingText,
        String vocabTermsText,
        boolean isReferencePage
    ) throws Exception {
        JSONObject p = new JSONObject();
        p.put("pageNumber", pageNumber);
        p.put("rawText", rawText);
        p.put("canonicalText", canonicalText);
        p.put("headingText", headingText);
        p.put("vocabTermsText", vocabTermsText);
        p.put("isReferencePage", isReferencePage);
        p.put("hasDose", rawText.contains("mg/kg"));
        p.put("hasThreshold", false);
        p.put("hasRedFlag", false);
        p.put("docLength", canonicalText.split("\\s+").length);
        return p;
    }

    private static JSONObject makeFact(
        String id,
        String bookTitle,
        int pageNumber,
        String sentence,
        String... conceptIds
    ) throws Exception {
        JSONObject f = new JSONObject();
        f.put("id", id);
        f.put("bookTitle", bookTitle);
        f.put("pageNumber", pageNumber);
        f.put("kind", "dose");
        f.put("sentence", sentence);
        f.put("highlightValue", "2 mg/kg");
        f.put("route", "IV");
        f.put("score", 92.5);
        JSONArray cIds = new JSONArray();
        for (String cid : conceptIds) {
            cIds.put(cid);
        }
        f.put("conceptIds", cIds);
        f.put("conceptTermsJson", "[\"propofol\"]");
        f.put("conceptIdsJson", cIds.toString());
        return f;
    }

    private int queryVocabDf(VadeSearchDatabaseHelper dbHelper, String term) {
        SQLiteDatabase db = dbHelper.getReadableDatabase();
        try (Cursor c = db.rawQuery("SELECT df FROM vocab_terms WHERE term = ?", new String[]{ term })) {
            return c.moveToFirst() ? c.getInt(0) : 0;
        }
    }

    @Test
    public void vocabDfRemainsExactAcrossReUpsertsOverwritesAndBookRemoval() throws Exception {
        JSONArray book1Pages = new JSONArray();
        book1Pages.put(makePage(
            1,
            "Propofol induction dose is 2 mg/kg IV in healthy adults.",
            "propofol induction dose healthy adults",
            "propofol induction",
            "propofol induction dose",
            false
        ));
        book1Pages.put(makePage(
            2,
            "Propofol hypotension requires vasopressor readiness.",
            "propofol hypotension vasopressor",
            "hemodynamics",
            "propofol hypotension vasopressor",
            false
        ));

        JSONArray book1Facts = new JSONArray();
        book1Facts.put(makeFact("fact-b1-p1", "Miller Anesthesia", 1, "Propofol 2 mg/kg IV", "drug:propofol"));

        helper.upsertPagesBatch("book-1", "Miller Anesthesia", book1Pages, book1Facts, null);

        assertEquals(2, queryVocabDf(helper, "propofol"));
        assertEquals(1, queryVocabDf(helper, "induction"));
        assertEquals(1, queryVocabDf(helper, "hypotension"));

        // Re-upserting the exact same pages MUST NOT inflate vocab_terms.df
        helper.upsertPagesBatch("book-1", "Miller Anesthesia", book1Pages, book1Facts, null);
        assertEquals(2, queryVocabDf(helper, "propofol"));
        assertEquals(1, queryVocabDf(helper, "induction"));
        assertEquals(1, queryVocabDf(helper, "hypotension"));

        // Overwriting page 1 with changed vocabulary must decrement/prune removed terms and add new ones
        JSONArray updatedPage1 = new JSONArray();
        updatedPage1.put(makePage(
            1,
            "Ketamine induction 1.5 mg/kg IV preserves airway reflexes.",
            "ketamine induction airway reflexes",
            "ketamine",
            "ketamine induction airway",
            false
        ));
        helper.upsertPagesBatch("book-1", "Miller Anesthesia", updatedPage1, new JSONArray(), null);

        assertEquals(1, queryVocabDf(helper, "propofol"));
        assertEquals(0, queryVocabDf(helper, "dose"));
        assertFalse(helper.hasExactTerm("dose"));
        assertEquals(1, queryVocabDf(helper, "ketamine"));
        assertEquals(1, queryVocabDf(helper, "induction"));

        // Old clinical fact on overwritten page 1 must be cleared
        assertEquals(0, helper.getConceptFacts(Collections.singletonList("drug:propofol"), 20).length());

        // Add second book sharing "propofol" and having unique "sevoflurane"
        JSONArray book2Pages = new JSONArray();
        book2Pages.put(makePage(
            10,
            "Sevoflurane MAC and propofol synergy.",
            "sevoflurane mac propofol synergy",
            "volatile agents",
            "sevoflurane propofol synergy",
            false
        ));
        JSONArray book2Facts = new JSONArray();
        book2Facts.put(makeFact("fact-b2-p10", "Barash", 10, "Sevoflurane + Propofol", "drug:propofol"));
        helper.upsertPagesBatch("book-2", "Barash", book2Pages, book2Facts, null);

        assertEquals(2, queryVocabDf(helper, "propofol"));
        assertEquals(1, queryVocabDf(helper, "sevoflurane"));

        // Removing book-1 must decrement shared "propofol" back to 1 and prune book-1-only terms
        helper.removeBook("book-1");

        assertEquals(1, queryVocabDf(helper, "propofol"));
        assertEquals(1, queryVocabDf(helper, "sevoflurane"));
        assertEquals(0, queryVocabDf(helper, "ketamine"));
        assertEquals(0, queryVocabDf(helper, "hypotension"));
        assertFalse(helper.hasExactTerm("ketamine"));
        assertFalse(helper.hasExactTerm("hypotension"));

        // Book-2 facts remain intact; book-1 page numbers are empty
        assertEquals(0, helper.getBookPageNumbers("book-1").length());
        assertEquals(1, helper.getBookPageNumbers("book-2").length());
        assertEquals(10, helper.getBookPageNumbers("book-2").getInt(0));
        assertEquals(1, helper.getConceptFacts(Collections.singletonList("drug:propofol"), 20).length());

        // Removing book-2 leaves vocab_terms completely empty
        helper.removeBook("book-2");
        assertEquals(0, queryVocabDf(helper, "propofol"));
        assertEquals(0, queryVocabDf(helper, "sevoflurane"));
        assertEquals(0, helper.getStats().getLong("uniqueTerms"));
        assertEquals(0, helper.getStats().getLong("tokenizedPages"));
    }

    @Test
    public void defaultFtsModuleSupportsSearchReferenceFilteringAndRemoval() throws Exception {
        String module = helper.getFtsModule();
        assertTrue("Expected fts5 or fts4, got: " + module, "fts5".equals(module) || "fts4".equals(module));

        JSONArray pages = new JSONArray();
        pages.put(makePage(
            12,
            "Sugammadex reverses rocuronium rapidly at 16 mg/kg IV.",
            "sugammadex reverses rocuronium rapidly",
            "neuromuscular blockade reversal",
            "sugammadex rocuronium reversal",
            false
        ));
        pages.put(makePage(
            99,
            "References: Sugammadex pharmacology review 2021.",
            "references sugammadex pharmacology review",
            "references",
            "sugammadex pharmacology",
            true
        ));
        helper.upsertPagesBatch("book-nmb", "Stoelting", pages, null, null);

        // Exclude reference pages
        JSObject nonRefRes = helper.searchFts("sugammadex", null, null, false, 20);
        assertEquals(1, nonRefRes.getJSONArray("hits").length());
        assertEquals(12, nonRefRes.getJSONArray("hits").getJSONObject(0).getInt("pageNumber"));

        // Include reference pages
        JSObject allRes = helper.searchFts("sugammadex", null, null, true, 20);
        assertEquals(2, allRes.getJSONArray("hits").length());

        // Remove book and ensure FTS index no longer returns stale hits
        helper.removeBook("book-nmb");
        JSObject afterRemove = helper.searchFts("sugammadex", null, null, true, 20);
        assertEquals(0, afterRemove.getJSONArray("hits").length());
    }

    @Test
    public void fts4FallbackPathIndexesSearchesAndRemovesCleanly() throws Exception {
        String fts4DbName = "vade_search_fts4_" + UUID.randomUUID() + ".db";
        VadeSearchDatabaseHelper fts4Helper = new VadeSearchDatabaseHelper(context, fts4DbName, true);
        try {
            assertEquals("fts4", fts4Helper.getFtsModule());

            JSONArray pages = new JSONArray();
            pages.put(makePage(
                5,
                "Dantrolene 2.5 mg/kg IV is first-line for malignant hyperthermia.",
                "dantrolene malignant hyperthermia crisis",
                "malignant hyperthermia",
                "dantrolene malignant hyperthermia",
                false
            ));
            pages.put(makePage(
                44,
                "Bibliography: Dantrolene historical note.",
                "bibliography dantrolene historical",
                "bibliography",
                "dantrolene bibliography",
                true
            ));
            fts4Helper.upsertPagesBatch("book-mh", "Morgan & Mikhail", pages, null, null);

            // Search excluding references
            JSObject res = fts4Helper.searchFts("dantrolene", Collections.singletonList("book-mh"), null, false, 10);
            assertEquals("fts4", res.getString("ftsModule"));
            assertEquals(1, res.getJSONArray("hits").length());
            assertEquals(5, res.getJSONArray("hits").getJSONObject(0).getInt("pageNumber"));

            // Overwrite page 5 in FTS4 mode and verify updated terms match while old term no longer matches
            JSONArray overwritten = new JSONArray();
            overwritten.put(makePage(
                5,
                "Ryanodex formulation delivers dantrolene rapidly.",
                "ryanodex formulation dantrolene rapidly",
                "ryanodex protocol",
                "ryanodex dantrolene",
                false
            ));
            fts4Helper.upsertPagesBatch("book-mh", "Morgan & Mikhail", overwritten, null, null);

            assertEquals(1, fts4Helper.searchFts("ryanodex", null, null, false, 10).getJSONArray("hits").length());
            assertEquals(0, fts4Helper.searchFts("hyperthermia", null, null, false, 10).getJSONArray("hits").length());
            assertEquals(0, queryVocabDf(fts4Helper, "hyperthermia"));

            // Remove book in FTS4 mode
            fts4Helper.removeBook("book-mh");
            assertEquals(0, fts4Helper.searchFts("dantrolene", null, null, true, 10).getJSONArray("hits").length());
            assertEquals(0, queryVocabDf(fts4Helper, "dantrolene"));
        } finally {
            fts4Helper.close();
            context.deleteDatabase(fts4DbName);
        }
    }

    @Test
    public void getBookPageNumbersReturnsSortedDeltaPages() throws Exception {
        JSONArray pages = new JSONArray();
        pages.put(makePage(30, "Page 30", "alpha", "", "alpha", false));
        pages.put(makePage(3, "Page 3", "beta", "", "beta", false));
        pages.put(makePage(15, "Page 15", "gamma", "", "gamma", false));

        helper.upsertPagesBatch("book-sorted", "Test Book", pages, null, null);

        JSArray nums = helper.getBookPageNumbers("book-sorted");
        assertEquals(3, nums.length());
        assertEquals(Arrays.asList(3, 15, 30), Arrays.asList(nums.getInt(0), nums.getInt(1), nums.getInt(2)));
    }
}
