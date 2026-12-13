package com.gracewood.industry.pings;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class DutyPingStoreTest {

    @Test
    public void throttleWindowLeavesTwoMinuteSlackForFifteenMinuteCadence() {
        assertEquals(13 * 60_000L, DutyPingStore.throttleWindowMs(15));
        assertEquals(3 * 60_000L, DutyPingStore.throttleWindowMs(5));
        assertEquals(30_000L, DutyPingStore.throttleWindowMs(1));
    }

    @Test
    public void detectsSessionClosedFromServerJsonResponse() {
        assertTrue(DutyPingStore.isSessionClosedResponse("{\"inserted\":0,\"dropped\":2,\"sessionClosed\":true,\"data\":[]}"));
        assertFalse(DutyPingStore.isSessionClosedResponse("{\"inserted\":1,\"dropped\":0,\"sessionClosed\":false,\"data\":[]}"));
        assertFalse(DutyPingStore.isSessionClosedResponse(""));
        assertFalse(DutyPingStore.isSessionClosedResponse(null));
        assertFalse(DutyPingStore.isSessionClosedResponse("not-json"));
    }
}
