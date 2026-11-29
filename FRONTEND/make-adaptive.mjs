import sharp from 'sharp'

const size = 1024
const fill = 0.66 // 0.60 = smaller, 0.72 = larger

// 1. cut off the empty black margin around the logo
const trimmed = await sharp('original/icon-only.png')
  .trim({ background: '#000000', threshold: 25 })
  .toBuffer()

// 2. fit the logo into the canvas
const logo = await sharp(trimmed)
  .resize(Math.round(size * fill), Math.round(size * fill), {
    fit: 'inside',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .toBuffer()

// 3. foreground: logo centered on a transparent canvas
await sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: logo, gravity: 'center' }])
  .png().toFile('assets/icon-foreground.png')

// 4. background: plain black
await sharp({ create: { width: size, height: size, channels: 4, background: '#000000' } })
  .png().toFile('assets/icon-background.png')

console.log('done')