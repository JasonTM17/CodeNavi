#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { creationalPacks } from './packs/creational.mjs';
import { structuralPacks } from './packs/structural.mjs';
import { behavioralPacks } from './packs/behavioral.mjs';

const require = createRequire(import.meta.url);
const domain = require('../../../../apps/api/src/domain/validation.cjs');

const root = resolve(import.meta.dirname, '../../../..', 'content', 'problems', 'design-patterns');
const problemsRoot = resolve(root, '..');
const catalogPath = join(root, 'catalog.json');
const existing = existsSync(catalogPath) ? JSON.parse(readFileSync(catalogPath, 'utf8')) : { problems: [] };
const problemIds = new Map(
    (existing.problems || []).filter((item) => item.slug && Number.isInteger(item.problemId)).map((item) => [item.slug, item.problemId]),
);
const usedIds = readdirSync(problemsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(problemsRoot, entry.name, 'catalog.json')))
    .flatMap((entry) => {
        try {
            return JSON.parse(readFileSync(join(problemsRoot, entry.name, 'catalog.json'), 'utf8')).problems || [];
        } catch {
            return [];
        }
    })
    .map((item) => item.problemId)
    .filter(Number.isInteger);
let nextProblemId = Math.max(0, ...usedIds) + 1;
function problemIdFor(slug) {
    if (!problemIds.has(slug)) problemIds.set(slug, nextProblemId++);
    return problemIds.get(slug);
}
const allPacks = [...creationalPacks, ...structuralPacks, ...behavioralPacks];

const defaultLimits = {
    cpuMs: 5000,
    wallMs: 12000,
    memoryMb: 512,
    pids: 64,
    outputBytes: 1048576,
    compileMs: 20000,
    maxSourceBytes: 131072,
};

const catalogItems = [];

for (const pack of allPacks) {
    const manifest = {
        contractVersion: 1,
        title: pack.title,
        statement: pack.statement,
        mode: 'design_pattern',
        runtimes: ['cpp', 'python', 'java', 'javascript'],
        difficulty: pack.difficulty,
        tags: pack.tags,
        limits: defaultLimits,
        provenance: {
            author: 'CodeNavi',
            license: 'CC0-1.0',
            origin: 'CodeNavi Design Pattern Studio',
        },
        samples: pack.samples,
        testcases: pack.testcases,
        starterCode: pack.starterCode,
        referenceSolutions: pack.referenceSolutions,
        mutantSolutions: pack.mutantSolutions,
        editorial: pack.editorial,
        designPattern: pack.designPattern,
    };

    const validated = domain.validateManifest(manifest);
    const dir = join(root, pack.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'problem.json'), JSON.stringify(validated, null, 2) + '\n', 'utf8');

    catalogItems.push({
        problemId: problemIdFor(pack.slug),
        slug: pack.slug,
        title: pack.title,
        mode: 'design_pattern',
        patternFamily: pack.designPattern.patternFamily,
        patternName: pack.designPattern.patternName,
        difficulty: pack.difficulty,
        testcases: pack.testcases.length,
        status: 'certified-local',
    });
}

const catalog = {
    contractVersion: 1,
    count: catalogItems.length,
    problems: catalogItems,
};
writeFileSync(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n', 'utf8');
console.log(`Generated and validated ${catalogItems.length} Design Pattern Studio packs.`);
