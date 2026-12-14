import { describe, expect, it } from 'vitest'
import { FRAME_GUIDES, guideRect, outputFileName, timestampName } from './image'

describe('guideRect', () => {
  it('null aspect is the full frame', () => {
    expect(guideRect(640, 480, null)).toEqual({ x: 0, y: 0, width: 640, height: 480 })
  })
  it.each([
    [1280, 720],
    [720, 1280],
    [1000, 1000],
    [4000, 3000],
    [101, 53],
  ])('stays inside the frame with correct aspect (%i x %i)', (W, H) => {
    for (const g of FRAME_GUIDES) {
      if (g.aspect === null) continue
      const r = guideRect(W, H, g.aspect)
      expect(r.x).toBeGreaterThanOrEqual(0)
      expect(r.y).toBeGreaterThanOrEqual(0)
      expect(r.x + r.width).toBeLessThanOrEqual(W)
      expect(r.y + r.height).toBeLessThanOrEqual(H)
      expect(r.width).toBeLessThanOrEqual(W * 0.9 + 1)
      expect(r.height).toBeLessThanOrEqual(H * 0.9 + 1)
      const want = W >= H ? g.aspect : 1 / g.aspect
      expect(r.width / r.height).toBeCloseTo(want, 1)
    }
  })
  it('is centred', () => {
    const r = guideRect(1000, 800, 1)
    expect(Math.abs(r.x - (1000 - r.width - r.x))).toBeLessThanOrEqual(1)
    expect(Math.abs(r.y - (800 - r.height - r.y))).toBeLessThanOrEqual(1)
  })
  it('landscape 3:2 in 1200x1000 is width limited', () => {
    expect(guideRect(1200, 1000, 1.5)).toEqual({ x: 60, y: 140, width: 1080, height: 720 })
  })
  it('portrait frame flips the aspect', () => {
    const r = guideRect(600, 1000, 1.5)
    expect(r.height).toBeGreaterThan(r.width)
  })
})

describe('timestampName / outputFileName', () => {
  it('formats local time with zero padding', () => {
    expect(timestampName('neggy', new Date(2026, 0, 2, 3, 4, 5))).toBe('neggy-20260102-030405')
  })
  it('honours the prefix', () => {
    expect(timestampName('x', new Date(2026, 11, 31, 23, 59, 59))).toBe('x-20261231-235959')
  })
  it('default matches the pattern', () => {
    expect(timestampName()).toMatch(/^neggy-\d{8}-\d{6}$/)
  })
  it('outputFileName appends -positive.jpg', () => {
    expect(outputFileName('holiday')).toBe('holiday-positive.jpg')
  })
})
