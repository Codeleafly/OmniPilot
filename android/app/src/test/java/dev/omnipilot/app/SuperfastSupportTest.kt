package dev.omnipilot.app

import dev.omnipilot.app.protocol.PointDto
import dev.omnipilot.app.service.IntRect
import dev.omnipilot.app.service.RawSelectorMatch
import dev.omnipilot.app.service.SelectorCandidate
import dev.omnipilot.app.service.SelectorOccluder
import dev.omnipilot.app.service.SuperfastSupport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SuperfastSupportTest {

    @Test
    fun clipToVisibleBounds_skipsOffscreenAndThinSlivers() {
        val root = IntRect(0, 0, 1080, 2400)

        assertEquals(
            IntRect(100, 200, 500, 300),
            SuperfastSupport.clipToVisibleBounds(IntRect(100, 200, 500, 300), root),
        )
        assertEquals(
            IntRect(100, 2300, 500, 2400),
            SuperfastSupport.clipToVisibleBounds(IntRect(100, 2300, 500, 2500), root),
        )
        assertNull(SuperfastSupport.clipToVisibleBounds(IntRect(100, 2450, 500, 2550), root))
        assertNull(SuperfastSupport.clipToVisibleBounds(IntRect(100, 2398, 500, 2400), root))
    }

    @Test
    fun adjustBoundsForOccluders_trimsStickyFooterAndRejectsFullyCovered() {
        val footerBtn = IntRect(560, 1960, 1020, 2080)

        val partiallyCovered = IntRect(40, 1900, 1040, 2020)
        assertEquals(
            IntRect(40, 1900, 1040, 1960),
            SuperfastSupport.adjustBoundsForOccluders(partiallyCovered, listOf(footerBtn)),
        )

        val fullyCovered = IntRect(40, 1970, 1040, 2060)
        assertNull(SuperfastSupport.adjustBoundsForOccluders(fullyCovered, listOf(footerBtn)))

        val clearAbove = IntRect(40, 1500, 1040, 1620)
        assertEquals(clearAbove, SuperfastSupport.adjustBoundsForOccluders(clearAbove, listOf(footerBtn)))
    }

    @Test
    fun isSameOrRelatedPath_distinguishesSiblingsAndAncestors() {
        assertTrue(SuperfastSupport.isSameOrRelatedPath("0/1/2", "0/1/2"))
        assertTrue(SuperfastSupport.isSameOrRelatedPath("0/1", "0/1/2/3"))
        assertTrue(SuperfastSupport.isSameOrRelatedPath("0/1/2", "0/1"))
        assertFalse(SuperfastSupport.isSameOrRelatedPath("0/1/2", "0/2/1"))
        assertFalse(SuperfastSupport.isSameOrRelatedPath("0/1", "0/10"))
    }

    @Test
    fun selectBestMatches_deduplicatesWrapperAndChildAndPrefersUnoccluded() {
        val rowRect = IntRect(40, 1200, 1040, 1320)
        val occludedRect = IntRect(40, 1970, 1040, 2060)
        val footer = listOf(SelectorOccluder(IntRect(560, 1960, 1020, 2080), "0/2/1"))

        val wrapperMatch = RawSelectorMatch(
            candidate = SelectorCandidate("m1", "Showcase / Project", "", "", "android.view.View", rowRect.center()),
            rect = rowRect,
            isExact = true,
            isDirectLabel = false,
            path = "0/1/0",
        )
        val childMatch = RawSelectorMatch(
            candidate = SelectorCandidate("m2", "Showcase / Project", "", "", "android.widget.TextView", rowRect.center()),
            rect = rowRect,
            isExact = true,
            isDirectLabel = true,
            path = "0/1/0",
        )
        val hiddenDuplicate = RawSelectorMatch(
            candidate = SelectorCandidate("m3", "Showcase / Project", "", "", "android.widget.TextView", occludedRect.center()),
            rect = occludedRect,
            isExact = true,
            isDirectLabel = true,
            path = "0/1/9",
        )

        val resolved = SuperfastSupport.selectBestMatches(
            listOf(wrapperMatch, childMatch, hiddenDuplicate),
            footer,
            contains = false,
        )
        assertFalse(resolved.hadOccludedOnly)
        assertEquals(1, resolved.matches.size)
        assertEquals("m2", resolved.matches[0].ref)
        assertEquals(PointDto(540, 1260), resolved.matches[0].center)

        val onlyOccluded = SuperfastSupport.selectBestMatches(listOf(hiddenDuplicate), footer, contains = false)
        assertTrue(onlyOccluded.matches.isEmpty())
        assertTrue(onlyOccluded.hadOccludedOnly)
    }

    @Test
    fun selectBestMatches_footerButtonDoesNotOccludeItself() {
        val applyRect = IntRect(560, 1960, 1020, 2080)
        val footer = listOf(SelectorOccluder(applyRect, "0/2/1"))
        val applyMatch = RawSelectorMatch(
            candidate = SelectorCandidate("m1", "Apply", "", "", "android.widget.Button", applyRect.center()),
            rect = applyRect,
            isExact = true,
            isDirectLabel = true,
            path = "0/2/1",
        )
        val resolved = SuperfastSupport.selectBestMatches(listOf(applyMatch), footer, contains = false)
        assertFalse(resolved.hadOccludedOnly)
        assertEquals(1, resolved.matches.size)
        assertEquals(applyRect.center(), resolved.matches[0].center)
    }
}
