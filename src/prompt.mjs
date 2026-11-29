// Questions in the terminal, answered a line at a time. The key's answer is not
// echoed. When standard input isn't a terminal (a script, a pipe), the answers are
// read from it a line at a time, the key's too.
import readline from 'node:readline'

export function terminalPrompter({ input = process.stdin, output = process.stdout } = {}) {
  const tty = Boolean(input.isTTY && typeof input.setRawMode === 'function')
  let lines
  const waiting = []
  let ended = false

  function piped() {
    if (lines) return
    lines = []
    const rl = readline.createInterface({ input, terminal: false })
    rl.on('line', line => {
      const next = waiting.shift()
      if (next) next.resolve(line)
      else lines.push(line)
    })
    rl.on('close', () => {
      ended = true
      for (const w of waiting.splice(0)) w.reject(new Error('the input ended before every question was answered'))
    })
  }

  function nextLine(question) {
    output.write(question)
    piped()
    if (lines.length) {
      const line = lines.shift()
      output.write('\n')
      return Promise.resolve(line)
    }
    if (ended) return Promise.reject(new Error('the input ended before every question was answered'))
    return new Promise((resolve, reject) => waiting.push({ resolve: line => { output.write('\n'); resolve(line) }, reject }))
  }

  function visible(question) {
    return new Promise(resolve => {
      const rl = readline.createInterface({ input, output, terminal: true })
      rl.on('SIGINT', () => {
        rl.close()
        output.write('\n')
        process.exit(130)
      })
      rl.question(question, answer => {
        rl.close()
        resolve(answer)
      })
    })
  }

  function hidden(question) {
    return new Promise((resolve, reject) => {
      output.write(question)
      let text = ''
      let escape = false
      const finish = () => {
        input.removeListener('data', onData)
        input.setRawMode(false)
        input.pause()
        output.write('\n')
      }
      const onData = chunk => {
        for (const ch of String(chunk)) {
          if (escape) {
            // the rest of an arrow key or the like
            if (/[A-Za-z~]/.test(ch)) escape = false
            continue
          }
          if (ch === '\r' || ch === '\n') {
            finish()
            resolve(text)
            return
          }
          if (ch === '\u0003') {
            finish()
            process.exit(130)
          }
          if (ch === '\u0004' && !text) {
            finish()
            reject(new Error('the input ended before every question was answered'))
            return
          }
          if (ch === '\u001b') escape = true
          else if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1)
          else if (ch >= ' ') text += ch
        }
      }
      input.setRawMode(true)
      input.setEncoding('utf8')
      input.on('data', onData)
      input.resume()
    })
  }

  return {
    ask(question, { hidden: secret = false } = {}) {
      if (!tty) return nextLine(question)
      return secret ? hidden(question) : visible(question)
    },
    close() {
      if (lines) input.destroy?.()
    },
  }
}

// Answers given in advance, for tests: each question takes the next one.
export function scriptedPrompter(answers, { log } = {}) {
  const queue = [...answers]
  return {
    asked: [],
    ask(question, options = {}) {
      this.asked.push({ question, hidden: Boolean(options.hidden) })
      log?.(question)
      if (!queue.length) return Promise.reject(new Error(`no answer left for: ${question}`))
      return Promise.resolve(queue.shift())
    },
    close() {},
  }
}
