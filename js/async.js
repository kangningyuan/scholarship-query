export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 带并发上限的 map；任一 worker 失败则整体 reject。
 */
export function mapLimit(items, limit, worker) {
  const list = Array.from(items || [])
  const concurrency = Math.max(1, limit || 1)

  return new Promise((resolve, reject) => {
    const results = new Array(list.length)
    let cursor = 0
    let active = 0
    let finished = 0
    let failed = false

    if (!list.length) {
      resolve(results)
      return
    }

    function launch() {
      if (failed) return
      while (active < concurrency && cursor < list.length) {
        const index = cursor
        cursor += 1
        active += 1
        Promise.resolve()
          .then(() => worker(list[index], index))
          .then(
            (value) => {
              results[index] = value
            },
            (error) => {
              failed = true
              reject(error)
            }
          )
          .then(() => {
            active -= 1
            finished += 1
            if (!failed) {
              if (finished === list.length) resolve(results)
              else launch()
            }
          })
      }
    }

    launch()
  })
}

/**
 * 竞速：谁先成功用谁。
 * @param {{promise:Promise, abort?:Function}[]} tasks
 */
export function firstValid(tasks) {
  return new Promise((resolve, reject) => {
    let pending = tasks.length
    let settled = false
    if (!pending) {
      reject(new Error('没有可用任务'))
      return
    }

    tasks.forEach((task) => {
      task.promise.then(
        (value) => {
          if (settled) return
          settled = true
          resolve(value)
        },
        () => {
          pending -= 1
          if (!settled && pending === 0) reject(new Error('全部失败'))
        }
      )
    })
  })
}
