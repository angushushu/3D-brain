import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'

const root = new URL('../public/brain-maps/', import.meta.url)
const vertexCount = 64984
const hemisphere = 32492
const structureCount = 43
const missing = -32768
const headerSize = 24
const manifestHash = 'c466716ef4facc5993ffadcd92f2547e2c80c6e9a07461ba8462d47445c60939'

function read(name) {
  return readFileSync(new URL(name, root))
}

function json(name) {
  const data = read(name)
  const encoding = data[0] === 0xff ? 'utf16le' : 'utf8'
  return JSON.parse(data.toString(encoding).replace(/^\uFEFF/, ''))
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function decode(filename, magic, dimensions, payloadBytes) {
  const bytes = gunzipSync(read(filename))
  assert.equal(bytes.toString('ascii', 0, 8), magic)
  assert.equal(bytes.length, headerSize + payloadBytes, filename)
  assert.deepEqual(dimensions.map((_, index) => bytes.readUInt32LE(8 + index * 4)), dimensions)
  return bytes.subarray(headerSize)
}

function array(Type, payload, offset, length) {
  return new Type(payload.buffer, payload.byteOffset + offset, length)
}

function range(start, count) {
  return Array.from({ length: count }, (_, index) => start + index)
}

const catalog = json('catalog.json')
const entries = new Map(catalog.maps.map(entry => [entry.id, entry]))
const structureIds = [...range(104, 8), ...range(115, 7), ...range(201, 28)]
const faceCount = 64980
const flatFaceCountL = 59013
const flatFaceCountR = 58914
const geometry = decode(
  catalog.geometry, 'BMAPG002', [vertexCount, hemisphere, faceCount, faceCount],
  8 + vertexCount * 20 + (faceCount * 2 + flatFaceCountL + flatFaceCountR) * 6,
)
const mask = geometry.subarray(8 + vertexCount * 19, 8 + vertexCount * 20)
const lookup = decode(
  catalog.lookup, 'BMAPL001', [vertexCount, structureCount, 360, 68],
  vertexCount * 10 + structureCount * 4,
)
const glasser = array(Uint16Array, lookup, 0, vertexCount)
const desikan = array(Uint16Array, lookup, 2 * vertexCount, vertexCount)

test('all files have deterministic gzip headers, lengths and SHA-256 within 8 MiB', () => {
  const manifest = json('manifest.json')
  assert.equal(sha256(read('manifest.json')), manifestHash)
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
  assert.equal(paths.filter(path => path.isFile()).length, 56)
  assert.equal(Object.keys(manifest.files).length, 55)
  let total = read('manifest.json').length
  for (const [name, record] of Object.entries(manifest.files)) {
    const data = read(name)
    assert.equal(data.length, record.bytes, name)
    assert.equal(sha256(data), record.sha256, name)
    if (name.endsWith('.gz')) assert.equal(data.readUInt32LE(4), 0)
    total += data.length
  }
  assert.equal(manifest.budgetBytes, 8 * 1024 ** 2)
  assert.ok(total <= manifest.budgetBytes)
})

test('bilingual catalog groups maps by neuroscience topic', () => {
  assert.equal(catalog.schemaVersion, 1)
  assert.equal(catalog.vertexCount, vertexCount)
  assert.equal(catalog.structureCount, structureCount)
  assert.equal(entries.size, 60)
  assert.equal(catalog.maps.length, entries.size)
  const counts = {
    networks: 9,
    cognition: 2,
    receptors: 20,
    metabolism: 4,
    electrophysiology: 7,
    organization: 8,
    genes: 1,
    clinical: 9,
  }
  assert.deepEqual(catalog.categories.map(item => item.id), Object.keys(counts))
  for (const { id, nameZh, nameEn } of catalog.categories) {
    assert.match(nameZh, /\p{Script=Han}/u)
    assert.match(nameEn, /[a-z]/i)
    assert.doesNotMatch(nameZh + nameEn, /neuromaps/i)
    assert.equal(catalog.maps.filter(item => item.category === id).length, counts[id])
  }
  for (const entry of entries.values()) {
    assert.ok(entry.nameZh && entry.nameEn && entry.resolutionKind, entry.id)
    assert.ok(existsSync(new URL(entry.file, root)), entry.id)
  }
})

test('full native mesh retains anatomical position, very_inflated, butterfly flatmap and medial wall', () => {
  const flatCounts = array(Uint32Array, geometry, 0, 2)
  assert.deepEqual([...flatCounts], [flatFaceCountL, flatFaceCountR])
  const pial = array(Int16Array, geometry, 8, vertexCount * 3)
  const inflated = array(Int16Array, geometry, 8 + vertexCount * 6, vertexCount * 3)
  const flat = array(Int16Array, geometry, 8 + vertexCount * 12, vertexCount * 3)
  const relief = geometry.subarray(8 + vertexCount * 18, 8 + vertexCount * 19)
  const facesOffset = 8 + vertexCount * 20
  const faces = array(Uint16Array, geometry, facesOffset, faceCount * 6)
  const flatFaces = array(
    Uint16Array,
    geometry,
    facesOffset + faceCount * 12,
    (flatFaceCountL + flatFaceCountR) * 3,
  )
  const mid = array(Int16Array, lookup, vertexCount * 4, vertexCount * 3)
  assert.deepEqual(catalog.shapes, ['pial', 'inflated', 'flat'])
  assert.equal(mask.filter(value => value === 1).length, 59412)
  assert.ok(mask.every(value => value <= 1))
  assert.ok(new Set(relief).size > 200)
  assert.ok(faces.every(value => value < hemisphere))
  assert.ok(flatFaces.every(value => value < hemisphere))
  for (const axis of [0, 1, 2]) {
    const coords = pial.filter((_, index) => index % 3 === axis)
    assert.equal(Math.min(...coords), [-1323, -2071, -946][axis])
    assert.equal(Math.max(...coords), [1357, 1381, 1549][axis])
  }
  for (let index = 0; index < vertexCount; index++) {
    const x = inflated[index * 3]
    const fx = flat[index * 3]
    const fy = flat[index * 3 + 1]
    assert.ok(index < hemisphere ? x <= -240 : x >= 240)
    assert.ok(index < hemisphere ? fx <= -120 : fx >= 120)
    assert.equal(fy, 0)
    assert.equal(Number(glasser[index] > 0), mask[index])
    if (!mask[index]) {
      assert.equal(desikan[index], 0)
      assert.equal(relief[index], 0)
    }
    assert.ok(Math.abs(mid[index * 3] / 4 - pial[index * 3] / 20) < 5)
  }
})

test('at least 99% of valid pial vertices lie within 3 mm of a cortical voxel center', () => {
  const image = gunzipSync(read('../atlases/anatomical-mni152/cortex.nii.gz'))
  const labels = array(Uint16Array, image, image.readFloatLE(108), 91 * 109 * 91)
  const pial = array(Int16Array, geometry, 8, vertexCount * 3)

  function nearby(index) {
    // The atlas grid has 2 mm spacing and reverses X. A 3 mm radius is 1.5 grid steps.
    const x = 45 - pial[index * 3] / 40
    const y = 63 + pial[index * 3 + 1] / 40
    const z = 36 + pial[index * 3 + 2] / 40
    for (let i = Math.ceil(x - 1.5); i <= x + 1.5; i++) {
      for (let j = Math.ceil(y - 1.5); j <= y + 1.5; j++) {
        for (let k = Math.ceil(z - 1.5); k <= z + 1.5; k++) {
          if (!labels[i + 91 * (j + 109 * k)]) continue
          if ((x - i) ** 2 + (y - j) ** 2 + (z - k) ** 2 <= 2.25) return true
        }
      }
    }
    return false
  }

  const close = mask.filter((valid, index) => valid && nearby(index))
  assert.ok(close.length / catalog.validCount > 0.99)
})

test('native parcel lookups and non-contiguous anatomical IDs agree with atlas catalogs', () => {
  for (const [atlas, labels] of [['glasser360', glasser], ['desikan-killiany', desikan]]) {
    const rows = json('../atlases/' + atlas + '/atlas.json').labels
    for (const [index, side] of ['left', 'right'].entries()) {
      const ids = rows.filter(row => row.group === 'cortex' && row.hemisphere === side)
      const actual = labels.subarray(index * hemisphere, (index + 1) * hemisphere)
      assert.deepEqual(new Set(actual), new Set([0, ...ids.map(row => row.id)]))
    }
  }
  const anatomy = json('../atlases/anatomical-mni152/atlas.json').labels
  const source = anatomy.filter(row => row.group !== 'cortex')
  const dkIds = [35, 36, 37, 38, 0, 40, 41, 39, 76, 77, 78, 79, 81, 82, 80]
  dkIds.push(...Array(28).fill(0))
  assert.deepEqual([...array(Uint16Array, lookup, vertexCount * 10, 86)], [
    ...structureIds, ...dkIds,
  ])
  assert.deepEqual(catalog.dkCorticalIds, [...range(1, 34), ...range(42, 34)])
  for (const [index, row] of catalog.structures.entries()) {
    assert.equal(row.id, structureIds[index])
    assert.equal(row.dkId, dkIds[index] || null)
    assert.equal(row.nameEn, source[index].name_en)
    assert.equal(row.nameZh, source[index].name_zh)
    assert.equal(row.group, source[index].group)
  }
})

function structureVoxels() {
  const voxels = new Map(structureIds.map(id => [id, []]))
  for (const layer of ['subcortex', 'cerebellum']) {
    const image = gunzipSync(read('../atlases/anatomical-mni152/' + layer + '.nii.gz'))
    const labels = array(Uint16Array, image, image.readFloatLE(108), 91 * 109 * 91)
    labels.forEach((id, index) => {
      if (id) voxels.get(id).push(index)
    })
  }
  return voxels
}

// Yeo's 1 mm grid uses LAS-to-LIA axis permutation. Other masks use the atlas grid.
function networkSource(file) {
  const image = gunzipSync(read('../analysis/decoder/' + file))
  const offset = image.readFloatLE(108)
  if (file.includes('2mm')) return index => image[offset + index]
  assert.equal(image.readInt16LE(42), 256)
  return index => {
    const x = 90 - 2 * (index % 91)
    const y = -126 + 2 * (Math.floor(index / 91) % 109)
    const z = -72 + 2 * Math.floor(index / (91 * 109))
    const voxel = 127 - x + 256 * (147 - z + 256 * (145 + y))
    return image.readFloatLE(offset + voxel * 4)
  }
}

test('each network covers cortex and uses all source voxels for the 50% threshold', () => {
  const voxels = structureVoxels()
  const source = json('../analysis/decoder/manifest.json')
  assert.equal(Object.keys(source.network_references).length, 8)
  for (const [key, scheme] of Object.entries(source.network_references)) {
    const entry = entries.get(key)
    assert.deepEqual(entry.networks, scheme.networks)
    const count = scheme.networks.length
    const offset = vertexCount + structureCount + 1
    const payload = decode(
      entry.file, 'BMAPN001', [vertexCount, structureCount, count, 0],
      offset + structureCount * (count + 2) * 4,
    )
    const cortex = payload.subarray(0, vertexCount)
    const assigned = payload.subarray(vertexCount, offset - 1)
    const coverage = array(Float32Array, payload, offset, structureCount)
    const label = networkSource(source.files[key].file)
    assert.deepEqual(new Set(cortex), new Set(range(0, count + 1)))
    assert.ok(cortex.every((value, index) => mask[index] || !value))
    let missingValid = 0
    for (let index = 0; index < vertexCount; index++) {
      if (mask[index] && cortex[index] === 0) missingValid++
    }
    if (['yeo7', 'yeo17', 'cabnp12', 'kong17', 'shen8'].includes(key)) {
      assert.equal(missingValid, 0, `${key} should have zero cortical ribbon dropouts`)
    } else if (key === 'shirer13') {
      assert.ok(missingValid > 30000, 'Shirer 13 must preserve genuine sparse ROI coverage')
    }
    for (const [index, id] of structureIds.entries()) {
      const points = voxels.get(id)
      const votes = Array(count + 1).fill(0)
      for (const point of points) votes[label(point)]++
      const start = offset + 4 * (structureCount + index * (count + 1))
      assert.deepEqual([...array(Uint32Array, payload, start, count + 1)], votes)
      assert.equal(points.length, catalog.structures[index].voxelCount)
      const fraction = (points.length - votes[0]) / points.length
      assert.equal(coverage[index], Math.fround(fraction))
      const winner = votes.indexOf(Math.max(...votes.slice(1)), 1)
      assert.equal(assigned[index], fraction >= 0.5 ? winner : 0)
    }
    const expected = { shen8: 40, shirer13: 5 }
    assert.equal(assigned.filter(Boolean).length, expected[key] ?? 0)
    if (key === 'shirer13') {
      assert.ok(assigned.subarray(0, 15).every(value => !value))
      const covered = structureIds.filter((_, index) => assigned[index])
      assert.deepEqual(covered, [201, 202, 203, 204, 211])
    }
  }
})

test('NeuroMark keeps 105 overlapping components, true parcel means and all 14 domains', () => {
  const entry = entries.get('nm22')
  assert.equal(entry.resolutionKind, 'parcel-fine')
  assert.equal(entry.overlapping, true)
  const domains = 'CB VI-OT VI-OC PL SC-EH SC-ET SC-BG SM HC-IT HC-TP HC-FR TN-CE TN-DM TN-SA'
  assert.deepEqual(entry.subdomains, domains.split(' '))
  assert.deepEqual(new Set(entry.components.map(row => row.subdomain)), new Set(entry.subdomains))
  const payload = decode(entry.file, 'BMAPM001', [105, 360, 43, 14], 105 * (403 + 4) * 2)
  const values = array(Int16Array, payload, 0, 105 * 403)
  const peaks = array(Int16Array, payload, 105 * 403 * 2, 105 * 4)
  assert.equal(entry.components.length, 105)
  assert.ok(values.includes(missing))
  for (const [index, row] of entry.components.entries()) {
    assert.equal(row.component, index + 1)
    assert.deepEqual([...peaks.slice(index * 4, index * 4 + 4)], [
      ...row.peakMni, entry.subdomains.indexOf(row.subdomain),
    ])
    const scores = values.subarray(index * 403, index * 403 + 403)
    assert.ok(scores.some(score => score > 0))
    assert.ok(scores.some(score => score < 0 && score !== missing))
  }
  const licenses = read('LICENSES.txt').toString()
  for (const token of ['@angushushu', 'PR #7', 'Iraji et al. (2023)', 'Jensen et al. (2026)']) {
    assert.ok(licenses.includes(token))
  }

  // PR exports are private build inputs, absent in a fresh checkout.
  const cache = '../../.cache/pr7-neuromark/'
  if (!existsSync(new URL(cache, root))) return
  const cortical = json(cache + 'glasser360.json').maps
  const other = json(cache + 'anatomical-mni152.json').maps
  for (const [index, row] of entry.components.entries()) {
    const source = [
      ...range(1, 360).map(id => cortical[row.id][id]),
      ...structureIds.map(id => other[row.id][id]),
    ]
    source.forEach((score, column) => {
      const packed = values[index * 403 + column]
      // The JSON includes -0.000, which shares the integer encoding of 0.000.
      const expected = Object.is(score, -0) ? 0 : score
      assert.equal(packed === missing ? null : packed / 1000, expected ?? null)
    })
  }
})

test('NeuroStore preserves vertex masks, significant clusters and dual-FDR nuclei', () => {
  const entry = entries.get('neurostore')
  assert.equal(entry.resolutionKind, 'vertex-bundle')
  assert.equal(entry.kernelRadiusMm, 6)
  assert.match(entry.gate, /q_chi2_bh < 0\.05 && p_fisher < 0\.01/)
  const width = vertexCount + structureCount
  const payload = decode(
    entry.file, 'BMAPC002', [41, vertexCount, 43, 6], 41 * (4 + width * 2),
  )
  const rowMax = array(Float32Array, payload, 0, 41)
  const codes = array(Uint16Array, payload, 41 * 4, 41 * width)
  const source = json('../analysis/decoder/manifest.json').concepts
  const regions = json('../atlases/anatomical-mni152/functional-associations.json').regions
  assert.equal(entry.concepts.length, 41)
  const counts = []
  for (const [index, concept] of entry.concepts.entries()) {
    assert.equal(concept.id, source[index].id)
    assert.equal(concept.nameZh, source[index].name_zh)
    assert.equal(concept.nameEn, source[index].name)
    assert.equal(concept.studyCount, source[index].total_studies)
    const values = codes.subarray(index * width, (index + 1) * width)
    const scale = rowMax[index]
    assert.ok(Number.isFinite(scale) && scale > 0)
    assert.ok(values.includes(65534))
    let significant = 0
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      assert.equal(values[vertex] === 65535, mask[vertex] === 0)
      if (mask[vertex] && values[vertex] > 0) significant += 1
    }
    assert.ok(significant > 0 && significant < catalog.validCount)
    counts.push(significant)
    if (concept.nameEn === 'inhibition') assert.equal(significant, 2)
    if (concept.nameEn === 'working memory') {
      assert.equal(significant, 6067)
      assert.ok(new Set(values.subarray(0, vertexCount)).size > 360)
    }
    for (const [column, id] of structureIds.entries()) {
      const code = values[vertexCount + column]
      const row = regions['label:' + id].rankings.find(item => item.concept_id === concept.id)
      if (id === 209) {
        assert.equal(row, undefined)
        assert.equal(code, 65535)
        continue
      }
      const passes = row.z_association_raw > 0 &&
        row.q_association_bh < 0.05 && row.q_fisher_bh < 0.05
      if (!passes) {
        assert.equal(code, 0)
        continue
      }
      assert.ok(code > 0 && code < 65535)
      const decoded = code * scale / 65534
      assert.ok(Math.abs(decoded - row.z_association_raw) <= scale / (2 * 65534))
    }
  }
  assert.equal(counts.sort((left, right) => left - right)[20], 2143)
})

test('ENIGMA preserves signed effects including zero, with no brainstem or cerebellar data', () => {
  const reference = json('../multimodal/maps/desikan-killiany.json').maps
  const payload = decode('enigma-18.bin.gz', 'BMAPE001', [9, 68, 43, 14], 9 * 111 * 2)
  const disorders = ['scz', 'mdd', 'bd', 'adhd', 'asd', 'ocd', 'epi', 'tlel', '22q']
  let exactZeros = 0
  for (const [index, disorder] of disorders.entries()) {
    const entry = entries.get('enigma_' + disorder)
    assert.equal(entry.row, index)
    assert.equal(entry.defaultMode, 'combined')
    const ct = reference[entry.modes.ct.id]
    const sv = reference[entry.modes.sv.id]
    const scores = array(Int16Array, payload, index * 222, 111)
    const source = [
      ...catalog.dkCorticalIds.map(id => ct[id]),
      ...catalog.structures.map(row => sv[row.dkId]),
    ]
    assert.equal(scores.subarray(68).filter(value => value !== missing).length, 14)
    source.forEach((score, column) => {
      if (score === 0) exactZeros++
      assert.equal(scores[column] === missing ? undefined : scores[column] / 1000, score)
    })
  }
  assert.ok(exactZeros > 0)
})

test('AHBA references the two existing matrices and all searchable genes', () => {
  const entry = entries.get('ahba')
  assert.equal(entry.file, '../multimodal/genes-index.json')
  const index = json(entry.file)
  assert.equal(entry.resolutionKind, 'ahba-sparse')
  assert.equal(entry.searchEnabled, true)
  assert.equal(entry.nGenes, 15633)
  assert.equal(index.genes.length, entry.nGenes)
  assert.equal(entry.geneSets.length, 14)
  assert.deepEqual(entry.geneSets, index.geneSets)
  for (const atlas of ['glasser360', 'anatomical-mni152']) {
    assert.equal(entry.matrices[atlas], '../multimodal/genes/' + atlas + '.bin.gz')
    assert.equal(sha256(read(entry.matrices[atlas])), index.atlases[atlas].sha256)
  }
})

function pearson(actual, expected) {
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
  const center = values => {
    const average = mean(values)
    return values.map(value => value - average)
  }
  const x = center(actual)
  const y = center(expected)
  const dot = (left, right) => left.reduce((sum, value, i) => sum + value * right[i], 0)
  return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y))
}

test('all 40 scalars reproduce spatial correlations with correct coverage and native space', () => {
  const references = json('../multimodal/maps/glasser360.json').maps
  const maps = catalog.maps.filter(entry => entry.resolutionKind === 'vertex')
  assert.equal(maps.length, 40)
  assert.deepEqual(new Set(maps.map(entry => entry.id)), new Set(Object.keys(references)))
  assert.equal(entries.get('pet_sv2a').subgroup, 'Synaptic density')
  assert.equal(entries.get('org_neurosynth_pc1').category, 'cognition')
  for (const entry of maps) {
    const id = entry.id
    const right = ['org_evoexp', 'org_devexp'].includes(id)
    const pet = id.startsWith('pet_')
    const volume = pet || ['metab_asl_cbf', 'org_neurosynth_pc1'].includes(id)
    const flags = Number(volume) + 2 * Number(right)
    const payload = decode(
      entry.file, 'BMAPS001', [vertexCount, structureCount, flags, 0],
      16 + 2 * (vertexCount + structureCount),
    )
    const [min, max, p02, p98] = array(Float32Array, payload, 0, 4)
    assert.ok(min <= p02 && p02 < p98 && p98 <= max)
    const values = array(Int16Array, payload, 16, vertexCount + structureCount)
    assert.equal(entry.hasSubcortex, volume)
    const validStructures = values.subarray(vertexCount).filter(value => value !== missing)
    const partialCoverage = {
      pet_5ht1a: 40,
      pet_5ht1b: 41,
      pet_5ht2a: 42,
      pet_5ht4: 39,
      pet_5htt: 42,
      pet_gabaa: 42,
      metab_asl_cbf: 24,
    }
    assert.equal(validStructures.length, partialCoverage[id] ?? (volume ? 43 : 0), id)
    if (entry.nativeSpace === 'fsLR 32k') assert.equal(entry.projection, 'native')
    if (id.startsWith('meg_')) assert.match(entry.noteZh, /fsLR 4k/)
    const sums = new Float64Array(361)
    const counts = new Uint32Array(361)
    for (let index = 0; index < vertexCount; index++) {
      const value = values[index]
      if (!mask[index] || (right && index < hemisphere)) assert.equal(value, missing)
      if (value === missing) continue
      sums[glasser[index]] += min + (value + 32767) * (max - min) / 65534
      counts[glasser[index]]++
    }
    const ids = range(1, 360).filter(idNumber => {
      return counts[idNumber] && Number.isFinite(references[id][idNumber])
    })
    assert.equal(ids.length, entry.glasserPairs)
    assert.ok(ids.length >= (right ? 170 : 340))
    const correlation = pearson(
      ids.map(label => sums[label] / counts[label]),
      ids.map(label => references[id][label]),
    )
    assert.ok(Math.abs(correlation - entry.glasserPearson) < 5.1e-9, id)
    assert.ok(pet ? correlation > 0.90 : correlation >= 0.85, id)
  }
})
