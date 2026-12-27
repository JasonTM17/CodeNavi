#!/usr/bin/env node
/**
 * Generates Models.kt from OpenAPI components.schemas (Phase 09 contract lock).
 *
 * Source of truth: buildCodenaviOpenApiDocument().components.schemas (same pure builder that
 * renders codenavi-v1.yaml). Emits non-null Kotlin data class parameters WITHOUT default values
 * for every schema `required` field (nullable types allowed only where schema permits null), so
 * Jackson's Kotlin module and the explicit pre-pass both enforce required presence.
 *
 * Filename is intentionally NOT *.test.* so infra/scripts/gates/test.mjs never executes it as a suite.
 *
 * Usage:
 *   node tests/contracts/kotlin-mobile-client/generate-models.mjs
 *   node tests/contracts/kotlin-mobile-client/generate-models.mjs --check
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCodenaviOpenApiDocument } from '../build-codenavi-openapi.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MODELS_KT_PATH = join(HERE, 'src/main/kotlin/vn/codenavi/contracts/mobile/Models.kt');
export const MODELS_MANIFEST_PATH = join(HERE, 'models-manifest.json');

export const TOP_LEVEL_MODELS = Object.freeze(['BoundaryCodec', 'ErrorEnvelope', 'ProblemSummary', 'SessionPayload']);
const NESTED_CLASS_NAMES = Object.freeze({
    user: 'SessionUser',
    permissions: 'SessionPermissions',
    error: 'ErrorBody',
    recovery: 'ErrorRecovery',
});

function allowsNull(ps) {
    const types = Array.isArray(ps.type) ? ps.type : (ps.type ? [ps.type] : []);
    return types.includes('null') || (Array.isArray(ps.enum) && ps.enum.includes(null));
}

function kotlinNonNullBaseType(ps, propName) {
    if (ps['x-codec-int64']) return 'String';
    if (ps['x-negzero-probe']) return 'Double';
    if (ps.properties) {
        const cls = NESTED_CLASS_NAMES[propName];
        if (!cls) throw new Error(`Missing nested Kotlin class mapping for property ${propName}`);
        return cls;
    }
    const types = Array.isArray(ps.type) ? ps.type : [ps.type];
    if (types.includes('integer')) return 'Int';
    if (types.includes('boolean')) return 'Boolean';
    if (types.includes('number')) return 'Double';
    return 'String';
}

function renderDataClass(className, schema, { nestedPropertyTypes = null } = {}) {
    const required = new Set(schema.required || []);
    const lines = ['@JsonIgnoreProperties(ignoreUnknown = true)', `data class ${className}(`];
    const orderedNames = [...Object.keys(schema.properties)].sort();
    for (const propName of orderedNames) {
        const ps = schema.properties[propName];
        const isRequired = required.has(propName);
        const base = nestedPropertyTypes?.[propName] || kotlinNonNullBaseType(ps, propName);
        const nullable = isRequired ? allowsNull(ps) : true;
        const typeText = nullable ? `${base}?` : base;
        const defaultText = isRequired ? '' : ' = null';
        lines.push(`    val ${propName}: ${typeText}${defaultText},`);
    }
    lines.push(')');
    return { text: lines.join('\n'), orderedNames };
}

export function generateModelsKt(doc = buildCodenaviOpenApiDocument()) {
    const schemas = doc.components.schemas;
    const header = [
        '// GENERATED FILE — DO NOT EDIT BY HAND.',
        '// Regenerate: node tests/contracts/kotlin-mobile-client/generate-models.mjs',
        '// Source: codenavi-v1 components.schemas via tests/contracts/build-codenavi-openapi.mjs',
        'package vn.codenavi.contracts.mobile',
        '',
        'import com.fasterxml.jackson.annotation.JsonIgnoreProperties',
        '',
    ];
    const blocks = [];
    const manifest = { schemas: {} };

    // Nested helper data classes first.
    const nestedSpecs = [
        ['SessionUser', schemas.SessionPayload.properties.user, 'SessionUser'],
        ['SessionPermissions', schemas.SessionPayload.properties.permissions, 'SessionPermissions'],
        ['ErrorBody', schemas.ErrorEnvelope.properties.error, 'ErrorBody'],
        ['ErrorRecovery', schemas.ErrorEnvelope.properties.recovery, 'ErrorRecovery'],
    ];
    for (const [className, schema] of nestedSpecs) {
        const r = renderDataClass(className, schema);
        blocks.push(r.text);
        manifest.schemas[className] = {
            openApiSchema: schema.description ? 'nested' : 'nested',
            required: schema.required || [],
            properties: Object.fromEntries(r.orderedNames.map((n) => {
                const isReq = (schema.required || []).includes(n);
                const base = kotlinNonNullBaseType(schema.properties[n], n);
                const nullable = isReq ? allowsNull(schema.properties[n]) : true;
                return [n, `${base}${nullable ? '?' : ''}`];
            })),
        };
    }

    for (const name of [...TOP_LEVEL_MODELS].sort()) {
        const schema = schemas[name];
        const nestedTypes = {};
        for (const p of Object.keys(schema.properties)) {
            if (schema.properties[p].properties) {
                const cls = NESTED_CLASS_NAMES[p];
                nestedTypes[p] = cls;
            }
        }
        const r = renderDataClass(name, schema, { nestedPropertyTypes: nestedTypes });
        blocks.push(r.text);
        manifest.schemas[name] = {
            openApiSchema: name,
            required: schema.required || [],
            properties: Object.fromEntries(r.orderedNames.map((propName) => {
                const ps = schema.properties[propName];
                const isReq = (schema.required || []).includes(propName);
                const base = kotlinNonNullBaseType(ps, propName);
                const nullable = isReq ? allowsNull(ps) : true;
                return [propName, `${base}${nullable ? '?' : ''}`];
            })),
        };
    }

    return {
        modelsKt: `${header.join('\n')}\n${blocks.join('\n\n')}\n`,
        manifest: {
            schemaVersion: 1,
            generator: 'tests/contracts/kotlin-mobile-client/generate-models.mjs',
            rule: 'Every OpenAPI required field is a Kotlin constructor parameter WITHOUT a default value. Fields absent from required have default = null. Pre-pass checks key presence on JsonNode BEFORE treeToValue.',
            topLevelModels: [...TOP_LEVEL_MODELS].sort(),
            schemas: manifest.schemas,
        },
    };
}

function main() {
    const check = process.argv.includes('--check');
    const { modelsKt, manifest } = generateModelsKt();
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    if (check) {
        let ok = true;
        for (const [label, p, expected] of [
            ['Models.kt', MODELS_KT_PATH, modelsKt],
            ['models-manifest.json', MODELS_MANIFEST_PATH, manifestText],
        ]) {
            const actual = existsSync(p) ? readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : null;
            if (actual !== expected) {
                console.error(`MODELS DRIFT: ${label} differs from schema generator output`);
                ok = false;
            }
        }
        if (!ok) process.exit(1);
        console.log('OK Models.kt and models-manifest.json match OpenAPI schemas.');
        return;
    }
    writeFileSync(MODELS_KT_PATH, modelsKt, 'utf8');
    writeFileSync(MODELS_MANIFEST_PATH, manifestText, 'utf8');
    console.log(`Wrote ${MODELS_KT_PATH} and ${MODELS_MANIFEST_PATH}`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    main();
}
