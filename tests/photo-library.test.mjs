import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPrivateDocPath, isSequentialImageName, photosForModelFolder, photosForTemplate, shuffleItems } from '../src/assistant/photoLibrary.ts'

const photo = (id, ...variants) => ({ id, fingerprints: [id, ...variants] })

test('flags common verification and ID filenames while allowing portrait names', () => {
  assert.equal(isPrivateDocPath('verification-photo.jpg'), true)
  assert.equal(isPrivateDocPath('tania verifcation.jpg'), true)
  assert.equal(isPrivateDocPath('drivers_license.jpg'), true)
  assert.equal(isPrivateDocPath('front.jpg'), true)
  assert.equal(isPrivateDocPath('lila front.jpg'), true)
  assert.equal(isPrivateDocPath('lila back.jpg'), true)
  assert.equal(isPrivateDocPath('portrait-back-2.jpg'), false)
  assert.equal(isPrivateDocPath('01.jpg'), false)
})

test('recognizes only purely sequential numbered image filenames', () => {
  assert.equal(isSequentialImageName('01.jpg'), true)
  assert.equal(isSequentialImageName('06.JPG'), true)
  assert.equal(isSequentialImageName('1.png'), true)
  assert.equal(isSequentialImageName('12.jpeg'), true)
  assert.equal(isSequentialImageName('tania 1.JPG'), false)
  assert.equal(isSequentialImageName('Photo from Belle Femme Boutique.jpg'), false)
  assert.equal(isSequentialImageName('1 (1).png'), false)
})

const folderFile = webkitRelativePath => ({ name: webkitRelativePath.split('/').at(-1), webkitRelativePath })

test('selects only sequential numbered images from the matching model folder', () => {
  const files = [
    'Model pics/Tania/03.jpg',
    'Model pics/Tania/01.jpg',
    'Model pics/Tania/02.jpg',
    'Model pics/Tania/tania 1.JPG',
    'Model pics/Tania/Photo from Belle Femme Boutique.jpg',
    'Model pics/Tania/tania verifcation.jpg',
    'Model pics/Tania from Chile/01.jpg',
    'Model pics/Natalia/01.jpg',
  ].map(folderFile)
  const result = photosForModelFolder(files, 'Tania from Brazil')
  assert.equal(result.folderPath, 'Model pics/Tania')
  assert.deepEqual(result.folderFiles, files.slice(0, 5))
  assert.deepEqual(result.candidates, [files[1], files[2], files[0]])
  assert.equal(result.folderFileCount, 5)
  assert.deepEqual(result.privateFiles, [files[5]])
  assert.equal(result.ambiguous, false)
})

test('matches descriptor folders and refuses ambiguous matches', () => {
  const camila = ['Model pics/Camila - columbian_/2.png', 'Model pics/Camila - columbian_/1.png', 'Model pics/Other/2.png'].map(folderFile)
  assert.deepEqual(photosForModelFolder(camila, 'Camila from Colombia').candidates, [camila[1], camila[0]])

  const ambiguous = ['Model pics/Batch 1/Tania/01.jpg', 'Model pics/Batch 2/Tania/02.jpg'].map(folderFile)
  assert.deepEqual(photosForModelFolder(ambiguous, 'Tania from Brazil').candidates, [])
  assert.equal(photosForModelFolder(ambiguous, 'Tania from Brazil').ambiguous, true)
})

test('divides sequential photos up to 4 per template and reuses the same photos when fewer than 4 exist', () => {
  const ten = Array.from({ length: 10 }, (_, index) => photo(String(index + 1)))
  const firstTen = photosForTemplate(ten, 1)
  assert.deepEqual(firstTen.map(item => item.id), ['1', '2', '3', '4'])
  const secondTen = photosForTemplate(ten, 2, firstTen.flatMap(item => item.fingerprints))
  assert.deepEqual(secondTen.map(item => item.id), ['5', '6', '7', '8'])

  const six = Array.from({ length: 6 }, (_, index) => photo(String(index + 1)))
  const firstSix = photosForTemplate(six, 1)
  assert.deepEqual(firstSix.map(item => item.id), ['1', '2', '3'])
  const secondSix = photosForTemplate(six, 2, firstSix.flatMap(item => item.fingerprints))
  assert.deepEqual(secondSix.map(item => item.id), ['4', '5', '6'])

  const five = Array.from({ length: 5 }, (_, index) => photo(String(index + 1)))
  const firstFive = photosForTemplate(five, 1)
  assert.deepEqual(firstFive.map(item => item.id), ['1', '2', '3'])
  const secondFive = photosForTemplate(five, 2, firstFive.flatMap(item => item.fingerprints))
  assert.deepEqual(secondFive.map(item => item.id), ['4', '5'])

  const four = Array.from({ length: 4 }, (_, index) => photo(String(index + 1)))
  const firstFour = photosForTemplate(four, 1)
  assert.deepEqual(firstFour.map(item => item.id), ['1', '2'])
  const secondFour = photosForTemplate(four, 2, firstFour.flatMap(item => item.fingerprints))
  assert.deepEqual(secondFour.map(item => item.id), ['3', '4'])

  const three = Array.from({ length: 3 }, (_, index) => photo(String(index + 1)))
  const firstThree = photosForTemplate(three, 1)
  assert.deepEqual(firstThree.map(item => item.id), ['1', '2', '3'])
  const secondThree = photosForTemplate(three, 2, firstThree.flatMap(item => item.fingerprints))
  assert.deepEqual(secondThree.map(item => item.id), ['1', '2', '3'])

  const two = Array.from({ length: 2 }, (_, index) => photo(String(index + 1)))
  const firstTwo = photosForTemplate(two, 1)
  const secondTwo = photosForTemplate(two, 2, firstTwo.flatMap(item => item.fingerprints))
  assert.deepEqual(firstTwo.map(item => item.id), ['1', '2'])
  assert.deepEqual(secondTwo.map(item => item.id), ['1', '2'])
})

test('retries preserve assigned photos and exclude variants used by the other template', () => {
  const pool = [photo('blurred-a', 'original-a'), photo('b'), photo('c'), photo('d'), photo('e')]
  assert.deepEqual(photosForTemplate(pool, 2, ['original-a', 'b', 'c']).map(item => item.id), ['d', 'e'])
  assert.deepEqual(photosForTemplate(pool, 2, ['original-a'], ['c', 'd']).map(item => item.id), ['c', 'd'])
  assert.deepEqual(photosForTemplate(pool, 2, ['original-a'], ['blurred-a']), [])
})

test('shuffleItems preserves all items without dropping or duplicating', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f']
  const shuffled = shuffleItems(items, () => 0.25)
  assert.equal(shuffled.length, items.length)
  assert.deepEqual([...shuffled].sort(), [...items].sort())
})
