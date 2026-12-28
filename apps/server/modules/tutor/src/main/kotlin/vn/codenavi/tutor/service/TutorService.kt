package vn.codenavi.tutor.service

import org.springframework.stereotype.Service
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.domain.TutorSearchPolicy
import vn.codenavi.tutor.dto.TutorCapabilitiesResponse
import vn.codenavi.tutor.dto.TutorChunkDto
import vn.codenavi.tutor.dto.TutorSearchRequest
import vn.codenavi.tutor.dto.TutorSearchResponse

/**
 * Tutor read slice: authenticated Vietnamese lexical retrieval over the active approved snapshot.
 * Fail-closed source tombstones and ACL filtering are enforced in the PostgreSQL repository query.
 * Paid model generation/budget reservation is not exposed here because no model client exists yet.
 */
@Service
class TutorService(
    private val tutorApi: TutorApi,
) {
    fun capabilities(): TutorCapabilitiesResponse = TutorCapabilitiesResponse(
        contractVersion = 1,
        retrieval = "lexical_vi",
        pillars = TutorSearchPolicy.PILLARS,
        maxLimit = TutorSearchPolicy.MAX_LIMIT,
        requiresAuthentication = true,
    )

    fun search(principal: Principal, body: TutorSearchRequest): TutorSearchResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val input = TutorSearchPolicy.validate(body.pillar, body.query, body.exactToken, body.limit)
        val scopes = TutorSearchPolicy.allowedAclScopes(principal)
        val hits = tutorApi.searchLexical(
            domainId = principal.domainId,
            pillar = input.pillar,
            allowedAclScopes = scopes,
            query = input.query,
            exactToken = input.exactToken,
            limit = input.limit,
        )
        return TutorSearchResponse(
            contractVersion = 1,
            pillar = input.pillar,
            count = hits.size,
            items = hits.map { hit ->
                TutorChunkDto(
                    chunkId = hit.chunkId,
                    sourceId = hit.sourceId,
                    revisionId = hit.revisionId,
                    content = hit.content,
                )
            },
        )
    }
}
