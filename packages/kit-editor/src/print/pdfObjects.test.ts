import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { dictionary, printPdfObjects } from './pdfObjects'

it('finds the print pages of a PDF with compressed objects and a cross-reference stream (EM33)', async () => {
  const bytes = await readFile(new URL('../../../../examples/viewer-chat/files/quarterly-report.pdf', import.meta.url))
  const { trailer, resolve } = await printPdfObjects(bytes)
  const catalog = dictionary(await resolve(trailer.get('/Root')))
  const pages = dictionary(await resolve(catalog.get('/Pages')))
  expect(pages.get('/Count')).toBe('1')
  const children = await resolve(pages.get('/Kids'))
  expect(children).toHaveLength(1)
  const page = dictionary(await resolve(Array.isArray(children) ? children[0] : undefined))
  expect(page.get('/Type')).toBe('/Page')
  expect(await resolve(page.get('/MediaBox') ?? pages.get('/MediaBox'))).toEqual(['0', '0', '612', '792'])
})
