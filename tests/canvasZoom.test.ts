import test from 'node:test'
import assert from 'node:assert/strict'
import { bindCanvasZoom } from '../src/utils/canvasZoom'

function setup() {
  const canvas = Object.assign(new EventTarget(), {
    clientHeight: 500,
    getBoundingClientRect: () => ({ left: 20, top: 10, width: 800, height: 500 }),
  })
  const steps: [number, number, number][] = []
  const unbind = bindCanvasZoom(canvas as unknown as HTMLElement, (...args) => steps.push(args))
  function send(type: string, data = {}, cancelable = true) {
    const event = Object.assign(new Event(type, { cancelable }), data)
    canvas.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { steps, send, unbind }
}

test('普通滚轮保留平移，Ctrl / Meta 缩放保留指针位置并限制单步幅度', () => {
  const { steps, send } = setup()
  const wheel = { deltaY: 2, clientX: 130, clientY: 75 }
  assert.equal(send('wheel', wheel), false)
  assert.equal(send('wheel', { ...wheel, ctrlKey: true }, false), false)
  assert.equal(send('wheel', { ...wheel, ctrlKey: true }), true)
  assert.equal(send('wheel', { ...wheel, metaKey: true, deltaMode: 1, deltaY: -1 }), true)
  assert.equal(send('wheel', { ...wheel, ctrlKey: true, deltaMode: 2, deltaY: 1 }), true)
  assert.deepEqual(steps, [
    [Math.exp(-0.02), 130, 75],
    [Math.exp(0.1), 130, 75],
    [Math.exp(-0.1), 130, 75],
  ])
})

test('Safari 累计捏合转为相邻比例，同一手势的滚轮不重复缩放', () => {
  const { steps, send } = setup()
  const wheel = { ctrlKey: true, deltaY: -5, clientX: 0, clientY: 40 }
  assert.equal(send('gesturestart', { scale: 1 }), true)
  assert.equal(send('gesturechange', { scale: 1.5, clientX: 0, clientY: 40 }), true)
  assert.equal(send('wheel', wheel), true)
  assert.equal(send('gesturechange', { scale: 0 }), false)
  assert.equal(send('gesturechange', { scale: 1.2 }), true)
  assert.equal(send('gestureend'), true)
  assert.equal(send('wheel', wheel), true)
  assert.deepEqual(steps, [
    [1.5, 0, 40],
    [1.2 / 1.5, 420, 260], // No client coordinates: fall back to the canvas center.
    [Math.exp(0.05), 0, 40],
  ])
})

test('离开画布后释放滚轮与手势事件，交还浏览器缩放', () => {
  const { steps, send, unbind } = setup()
  unbind()
  assert.equal(send('wheel', { ctrlKey: true, deltaY: 10 }), false)
  assert.equal(send('gesturestart', { scale: 1 }), false)
  assert.equal(send('gesturechange', { scale: 1.5 }), false)
  assert.deepEqual(steps, [])
})
