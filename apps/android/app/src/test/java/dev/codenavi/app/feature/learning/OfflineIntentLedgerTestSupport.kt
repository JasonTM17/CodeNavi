package dev.codenavi.app.feature.learning

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

/** Test-only helper (moved out of production `src/main`): seeds a receipt row into an IntentStore. */
fun injectServerReceiptIntoStoreForTest(store: IntentStore, receipt: StoredReceipt) {
    val encoded = buildJsonObject {
        put("receiptId", JsonPrimitive(receipt.receiptId))
        put("idempotencyKey", JsonPrimitive(receipt.idempotencyKey))
        put("codeSnapshot", JsonPrimitive(receipt.codeSnapshot))
        put("finalized", JsonPrimitive(receipt.finalized))
        put("issuedAtServerMs", JsonPrimitive(receipt.issuedAtServerMs))
    }.toString()
    store.write("receipt:${receipt.idempotencyKey}", encoded.toByteArray(Charsets.UTF_8))
}
