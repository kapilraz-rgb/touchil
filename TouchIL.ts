//% color="#0284C7" weight=100 icon="\uf108" block="TouchIL"
namespace TouchIL {
    // --- Default IO:bit / Shield Pin Mapping ---
    let PIN_SCK = DigitalPin.P13
    let PIN_MISO = DigitalPin.P14
    let PIN_MOSI = DigitalPin.P15
    let PIN_CS = DigitalPin.P16
    let PIN_DC = DigitalPin.P1
    let PIN_RST = DigitalPin.P12
    let PIN_TCS = DigitalPin.P8

    const LCD_SPI_HZ = 8000000   // 8 MHz max hardware SPI on micro:bit V2 (nRF52833)
    const TOUCH_SPI_HZ = 1000000 // 1 MHz clean ADC clock for XPT2046

    let _width = 320
    let _height = 240
    let _rot = 1

    // --- Touch Calibration & Cached State ---
    let calMinX = 240
    let calMaxX = 3820
    let calMinY = 260
    let calMaxY = 3800
    let swapXY = true
    let flipX = false
    let flipY = true

    let _lastPressed = false
    let _lastX = 0
    let _lastY = 0

    // --- Pre-allocated DMA Buffers (Zero per-frame heap allocation) ---
    let lineBuf = pins.createBuffer(640)
    let dummyRx = pins.createBuffer(640)
    let cachedColor = -1
    let cmdBuf = pins.createBuffer(1)
    let winBuf = pins.createBuffer(4)
    let pxBuf = pins.createBuffer(2)

    // --- RGB565 Color Palette ---
    export const BLACK = 0x0000
    export const WHITE = 0xFFFF
    export const RED = 0xF800
    export const GREEN = 0x07E0
    export const BLUE = 0x001F
    export const CYAN = 0x07FF
    export const YELLOW = 0xFFE0
    export const ORANGE = 0xFD20
    export const MAGENTA = 0xF81F
    export const GRAY = 0x8410
    export const DARKGRAY = 0x4208
    export const LIGHTGRAY = 0xC618
    export const DARKGREEN = 0x03E0
    export const MAROON = 0x7800
    export const NAVY = 0x000F

    // --- Crisp 5x7 ASCII Bitmap Font (Chars 32..126) ---
    const FONT5X7 = hex`
        0000000000 00005f0000 0007000700 147f147f14 242a7f2a12 2313086462 3649552250 0005030000
        001c224100 0041221c00 14083e0814 08083e0808 0050300000 0808080808 0060600000 2010080402
        3e5149453e 00427f4000 4261514946 2141454b31 1814127f10 2745454539 3c4a494930 0171090503
        3649494936 064949291e 0036360000 0056360000 0814224100 1414141414 0041221408 0201510906
        324979413e 7e1111117e 7f49494936 3e41414122 7f4141221c 7f49494941 7f09090901 3e4149497a
        7f0808087f 00417f4100 2040413f01 7f08142241 7f40404040 7f020c027f 7f0408107f 3e4141413e
        7f09090906 3e4151215e 7f09192946 4649494931 01017f0101 3f4040403f 1f2040201f 3f4038403f
        6314081463 0708700807 6151494543 007f414100 0204081020 0041417f00 0402010204 4040404040
        0001020400 2054545478 7f48444438 3844444420 384444487f 3854545418 087e090102 0c5252523e
        7f08040478 00447d4000 2040443d00 7f10284400 00417f4000 7c04180478 7c08040478 3844444438
        7c14141408 081414187c 7c08040408 4854545420 043f444020 3c4040207c 1c2040201c 3c4030403c
        4428102844 0c5050503c 4464544c44 0008364100 00007f0000 0041360800 1008081008
    `

    function writeCmd(c: number) {
        pins.digitalWritePin(PIN_DC, 0)
        pins.digitalWritePin(PIN_CS, 0)
        cmdBuf[0] = c
        pins.spiTransfer(cmdBuf, cmdBuf)
        pins.digitalWritePin(PIN_CS, 1)
    }

    function writeData(d: number) {
        pins.digitalWritePin(PIN_DC, 1)
        pins.digitalWritePin(PIN_CS, 0)
        cmdBuf[0] = d
        pins.spiTransfer(cmdBuf, cmdBuf)
        pins.digitalWritePin(PIN_CS, 1)
    }

    function setAddrWindow(x0: number, y0: number, x1: number, y1: number) {
        pins.digitalWritePin(PIN_CS, 0)

        pins.digitalWritePin(PIN_DC, 0)
        cmdBuf[0] = 0x2A
        pins.spiTransfer(cmdBuf, cmdBuf)
        pins.digitalWritePin(PIN_DC, 1)
        winBuf[0] = x0 >> 8; winBuf[1] = x0 & 0xFF
        winBuf[2] = x1 >> 8; winBuf[3] = x1 & 0xFF
        pins.spiTransfer(winBuf, winBuf)

        pins.digitalWritePin(PIN_DC, 0)
        cmdBuf[0] = 0x2B
        pins.spiTransfer(cmdBuf, cmdBuf)
        pins.digitalWritePin(PIN_DC, 1)
        winBuf[0] = y0 >> 8; winBuf[1] = y0 & 0xFF
        winBuf[2] = y1 >> 8; winBuf[3] = y1 & 0xFF
        pins.spiTransfer(winBuf, winBuf)

        pins.digitalWritePin(PIN_DC, 0)
        cmdBuf[0] = 0x2C
        pins.spiTransfer(cmdBuf, cmdBuf)
        pins.digitalWritePin(PIN_DC, 1)
    }

    function prepLineColor(color: number) {
        if (cachedColor != color) {
            let hi = (color >> 8) & 0xFF
            let lo = color & 0xFF
            for (let i = 0; i < 640; i += 2) {
                lineBuf[i] = hi
                lineBuf[i + 1] = lo
            }
            cachedColor = color
        }
    }

    // =================================================================
    //  INITIALIZATION & CONFIGURATION
    // =================================================================

    /**
     * Set custom control pins before calling beginAll
     */
    //% block="TouchIL set pins CS %cs DC %dc RST %rst T_CS %tcs"
    //% group="Setup" weight=95
    export function setPins(cs: DigitalPin, dc: DigitalPin, rst: DigitalPin, tcs: DigitalPin) {
        PIN_CS = cs
        PIN_DC = dc
        PIN_RST = rst
        PIN_TCS = tcs
    }

    /**
     * Set custom SPI bus pins before calling beginAll
     */
    //% block="TouchIL set SPI SCK %sck MISO %miso MOSI %mosi"
    //% group="Setup" weight=94 advanced=true
    export function setSpiPins(sck: DigitalPin, miso: DigitalPin, mosi: DigitalPin) {
        PIN_SCK = sck
        PIN_MISO = miso
        PIN_MOSI = mosi
    }

    /**
     * Initialize ILI9341 LCD at 8MHz DMA SPI and XPT2046 Touchscreen
     */
    //% block="TouchIL init display rotation %rotation"
    //% rotation.defl=1
    //% group="Setup" weight=100
    export function beginAll(rotation: number = 1) {
        pins.digitalWritePin(PIN_CS, 1)
        pins.digitalWritePin(PIN_TCS, 1)
        pins.spiPins(PIN_MOSI, PIN_MISO, PIN_SCK)
        pins.spiFormat(8, 0)
        pins.spiFrequency(LCD_SPI_HZ)

        // Hardware reset pulse
        pins.digitalWritePin(PIN_RST, 1)
        basic.pause(10)
        pins.digitalWritePin(PIN_RST, 0)
        basic.pause(20)
        pins.digitalWritePin(PIN_RST, 1)
        basic.pause(120)

        writeCmd(0x01) // Software Reset
        basic.pause(120)
        writeCmd(0x28) // Display OFF

        writeCmd(0xCF); writeData(0x00); writeData(0xC1); writeData(0x30)
        writeCmd(0xED); writeData(0x64); writeData(0x03); writeData(0x12); writeData(0x81)
        writeCmd(0xE8); writeData(0x85); writeData(0x00); writeData(0x78)
        writeCmd(0xCB); writeData(0x39); writeData(0x2C); writeData(0x00); writeData(0x34); writeData(0x02)
        writeCmd(0xF7); writeData(0x20)
        writeCmd(0xEA); writeData(0x00); writeData(0x00)
        writeCmd(0xC0); writeData(0x23) // Power control 1
        writeCmd(0xC1); writeData(0x10) // Power control 2
        writeCmd(0xC5); writeData(0x3E); writeData(0x28) // VCM control 1
        writeCmd(0xC7); writeData(0x86) // VCM control 2
        writeCmd(0x3A); writeData(0x55) // 16-bit RGB565
        writeCmd(0xB1); writeData(0x00); writeData(0x18) // Frame rate
        writeCmd(0xB6); writeData(0x08); writeData(0x82); writeData(0x27)
        writeCmd(0x11) // Sleep Out
        basic.pause(120)
        setRotation(rotation)
        writeCmd(0x29) // Display ON
        fillScreen(BLACK)
    }

    /**
     * Set screen orientation (0=Portrait, 1=Landscape, 2=Portrait Flip, 3=Landscape Flip)
     */
    //% block="TouchIL set rotation %r"
    //% group="Setup" weight=90
    export function setRotation(r: number) {
        _rot = r & 3
        writeCmd(0x36)
        if (_rot == 0) { writeData(0x48); _width = 240; _height = 320 }
        else if (_rot == 1) { writeData(0x28); _width = 320; _height = 240 }
        else if (_rot == 2) { writeData(0x88); _width = 240; _height = 320 }
        else { writeData(0xE8); _width = 320; _height = 240 }
    }

    /**
     * Current display width in pixels
     */
    //% block="TouchIL screen width"
    //% group="Setup" weight=85
    export function width(): number {
        return _width
    }

    /**
     * Current display height in pixels
     */
    //% block="TouchIL screen height"
    //% group="Setup" weight=84
    export function height(): number {
        return _height
    }

    /**
     * Convert 8-bit R, G, B (0..255) into a 16-bit RGB565 color
     */
    //% block="RGB565 r %r g %g b %b"
    //% group="Drawing" weight=60
    export function rgb565(r: number, g: number, b: number): number {
        return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    }

    // =================================================================
    //  FAST DMA GRAPHICS PRIMITIVES
    // =================================================================

    /**
     * Fill entire screen at maximum DMA speed
     */
    //% block="fill screen %color"
    //% group="Drawing" weight=92
    export function fillScreen(color: number) {
        fillRect(0, 0, _width, _height, color)
    }

    /**
     * Fast DMA filled rectangle
     */
    //% block="fill rect x %x y %y w %w h %h color %color"
    //% group="Drawing" weight=90
    export function fillRect(x: number, y: number, w: number, h: number, color: number) {
        if (w <= 0 || h <= 0) return
        if (x < 0) { w += x; x = 0 }
        if (y < 0) { h += y; y = 0 }
        if (x + w > _width) w = _width - x
        if (y + h > _height) h = _height - y
        if (w <= 0 || h <= 0) return

        prepLineColor(color)
        setAddrWindow(x, y, x + w - 1, y + h - 1)
        let bytesPerRow = w * 2
        let rowSlice = (bytesPerRow == 640) ? lineBuf : lineBuf.slice(0, bytesPerRow)
        let rxSlice = (bytesPerRow == 640) ? dummyRx : dummyRx.slice(0, bytesPerRow)

        for (let row = 0; row < h; row++) {
            pins.spiTransfer(rowSlice, rxSlice)
        }
        pins.digitalWritePin(PIN_CS, 1)
    }

    /**
     * Draw a single pixel
     */
    //% block="draw pixel x %x y %y color %color"
    //% group="Drawing" weight=80
    export function drawPixel(x: number, y: number, color: number) {
        if (x < 0 || x >= _width || y < 0 || y >= _height) return
        setAddrWindow(x, y, x, y)
        pxBuf[0] = (color >> 8) & 0xFF
        pxBuf[1] = color & 0xFF
        pins.spiTransfer(pxBuf, pxBuf)
        pins.digitalWritePin(PIN_CS, 1)
    }

    /**
     * Draw a line (automatically uses DMA bars for horizontal and vertical lines)
     */
    //% block="draw line x0 %x0 y0 %y0 x1 %x1 y1 %y1 color %color"
    //% group="Drawing" weight=78
    export function drawLine(x0: number, y0: number, x1: number, y1: number, color: number) {
        if (y0 == y1) {
            fillRect(Math.min(x0, x1), y0, Math.abs(x1 - x0) + 1, 1, color)
            return
        }
        if (x0 == x1) {
            fillRect(x0, Math.min(y0, y1), 1, Math.abs(y1 - y0) + 1, color)
            return
        }
        let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1
        let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1
        let err = dx + dy
        while (true) {
            drawPixel(x0, y0, color)
            if (x0 == x1 && y0 == y1) break
            let e2 = 2 * err
            if (e2 >= dy) { err += dy; x0 += sx }
            if (e2 <= dx) { err += dx; y0 += sy }
        }
    }

    /**
     * Draw a rectangle outline
     */
    //% block="draw rect x %x y %y w %w h %h color %color"
    //% group="Drawing" weight=76
    export function drawRect(x: number, y: number, w: number, h: number, color: number) {
        fillRect(x, y, w, 1, color)
        fillRect(x, y + h - 1, w, 1, color)
        fillRect(x, y, 1, h, color)
        fillRect(x + w - 1, y, 1, h, color)
    }

    /**
     * Draw a circle outline
     */
    //% block="draw circle x %xc y %yc r %r color %color"
    //% group="Drawing" weight=74
    export function drawCircle(xc: number, yc: number, r: number, color: number) {
        let x = 0, y = r, d = 3 - 2 * r
        while (y >= x) {
            drawPixel(xc + x, yc + y, color); drawPixel(xc - x, yc + y, color)
            drawPixel(xc + x, yc - y, color); drawPixel(xc - x, yc - y, color)
            drawPixel(xc + y, yc + x, color); drawPixel(xc - y, yc + x, color)
            drawPixel(xc + y, yc - x, color); drawPixel(xc - y, yc - x, color)
            x++
            if (d > 0) { y--; d += 4 * (x - y) + 10 }
            else d += 4 * x + 6
        }
    }

    /**
     * Draw a filled circle using DMA horizontal scanlines
     */
    //% block="fill circle x %xc y %yc r %r color %color"
    //% group="Drawing" weight=73
    export function fillCircle(xc: number, yc: number, r: number, color: number) {
        let x = 0, y = r, d = 3 - 2 * r
        while (y >= x) {
            fillRect(xc - x, yc + y, 2 * x + 1, 1, color)
            fillRect(xc - x, yc - y, 2 * x + 1, 1, color)
            fillRect(xc - y, yc + x, 2 * y + 1, 1, color)
            fillRect(xc - y, yc - x, 2 * y + 1, 1, color)
            x++
            if (d > 0) { y--; d += 4 * (x - y) + 10 }
            else d += 4 * x + 6
        }
    }

    /**
     * Draw a rounded rectangle outline
     */
    //% block="draw round rect x %x y %y w %w h %h r %r color %color"
    //% group="Drawing" weight=72 advanced=true
    export function drawRoundRect(x: number, y: number, w: number, h: number, r: number, color: number) {
        fillRect(x + r, y, w - 2 * r, 1, color)
        fillRect(x + r, y + h - 1, w - 2 * r, 1, color)
        fillRect(x, y + r, 1, h - 2 * r, color)
        fillRect(x + w - 1, y + r, 1, h - 2 * r, color)
        let cx = 0, cy = r, d = 3 - 2 * r
        while (cy >= cx) {
            drawPixel(x + r - cx, y + r - cy, color); drawPixel(x + r - cy, y + r - cx, color)
            drawPixel(x + w - 1 - r + cx, y + r - cy, color); drawPixel(x + w - 1 - r + cy, y + r - cx, color)
            drawPixel(x + r - cx, y + h - 1 - r + cy, color); drawPixel(x + r - cy, y + h - 1 - r + cx, color)
            drawPixel(x + w - 1 - r + cx, y + h - 1 - r + cy, color); drawPixel(x + w - 1 - r + cy, y + h - 1 - r + cx, color)
            cx++
            if (d > 0) { cy--; d += 4 * (cx - cy) + 10 }
            else d += 4 * cx + 6
        }
    }

    /**
     * Draw a filled rounded rectangle using DMA scanlines
     */
    //% block="fill round rect x %x y %y w %w h %h r %r color %color"
    //% group="Drawing" weight=71 advanced=true
    export function fillRoundRect(x: number, y: number, w: number, h: number, r: number, color: number) {
        fillRect(x + r, y, w - 2 * r, h, color)
        let cx = 0, cy = r, d = 3 - 2 * r
        while (cy >= cx) {
            fillRect(x + r - cx, y + r - cy, 1, h - 2 * (r - cy), color)
            fillRect(x + w - 1 - r + cx, y + r - cy, 1, h - 2 * (r - cy), color)
            fillRect(x + r - cy, y + r - cx, 1, h - 2 * (r - cx), color)
            fillRect(x + w - 1 - r + cy, y + r - cx, 1, h - 2 * (r - cx), color)
            cx++
            if (d > 0) { cy--; d += 4 * (cx - cy) + 10 }
            else d += 4 * cx + 6
        }
    }

    /**
     * Draw crisp 5x7 text at scale 1, 2, or 3
     */
    //% block="draw text x %x y %y text %text color %color scale %scale"
    //% scale.defl=1
    //% group="Text & UI" weight=88
    export function drawText(x: number, y: number, text: string, color: number, scale: number = 1) {
        let cx = x
        for (let i = 0; i < text.length; i++) {
            let code = text.charCodeAt(i)
            if (code == 10) { cx = x; y += 8 * scale; continue }
            if (code < 32 || code > 126) code = 63
            let offset = (code - 32) * 5
            for (let col = 0; col < 5; col++) {
                let bits = FONT5X7[offset + col]
                for (let row = 0; row < 7; row++) {
                    if ((bits >> row) & 1) {
                        if (scale == 1) drawPixel(cx + col, y + row, color)
                        else fillRect(cx + col * scale, y + row * scale, scale, scale, color)
                    }
                }
            }
            cx += 6 * scale
        }
    }

    /**
     * Draw an integer value on screen
     */
    //% block="draw number x %x y %y num %n color %color scale %scale"
    //% scale.defl=1
    //% group="Text & UI" weight=86
    export function drawInt(x: number, y: number, n: number, color: number, scale: number = 1) {
        drawText(x, y, "" + Math.round(n), color, scale)
    }

    /**
     * Draw a touch button with centered label
     */
    //% block="draw button x %x y %y w %w h %h bg %bg fg %fg label %label"
    //% group="Text & UI" weight=84
    export function drawButton(x: number, y: number, w: number, h: number, bg: number, fg: number, label: string) {
        fillRect(x, y, w, h, bg)
        drawRect(x, y, w, h, GRAY)
        let tx = x + Math.max(2, Math.idiv(w - label.length * 6, 2))
        let ty = y + Math.max(2, Math.idiv(h - 7, 2))
        drawText(tx, ty, label, fg, 1)
    }

    // =================================================================
    //  XPT2046 RESISTIVE TOUCHSCREEN ENGINE
    // =================================================================

    function readXPT(cmd: number): number {
        pins.spiWrite(cmd)
        let hi = pins.spiWrite(0x00)
        let lo = pins.spiWrite(0x00)
        return ((hi << 8) | lo) >> 3
    }

    function median3(a: number, b: number, c: number): number {
        if ((a <= b && b <= c) || (c <= b && b <= a)) return b
        if ((b <= a && a <= c) || (c <= a && a <= b)) return a
        return c
    }

    /**
     * Set resistive touch calibration bounds and axis orientation
     */
    //% block="set touch calibration minX %minX maxX %maxX minY %minY maxY %maxY swapXY %swap flipX %fx flipY %fy"
    //% group="Touch" weight=70 advanced=true
    export function setCalibration(minX: number, maxX: number, minY: number, maxY: number, swap: boolean, fx: boolean, fy: boolean) {
        calMinX = minX; calMaxX = maxX
        calMinY = minY; calMaxY = maxY
        swapXY = swap; flipX = fx; flipY = fy
    }

    /**
     * Poll XPT2046 resistive touch. Updates touch cache and returns [pressed (1/0), x, y]
     */
    //% block="get touch"
    //% group="Touch" weight=95
    export function getTouch(): number[] {
        pins.spiFrequency(TOUCH_SPI_HZ)
        pins.digitalWritePin(PIN_TCS, 0)

        let z1 = readXPT(0xB1)
        let z2 = readXPT(0xC1)
        let z = z1 + 4095 - z2
        if (z < 350) {
            readXPT(0x80)
            pins.digitalWritePin(PIN_TCS, 1)
            pins.spiFrequency(LCD_SPI_HZ)
            _lastPressed = false
            return [0, _lastX, _lastY]
        }

        let rx = median3(readXPT(0xD1), readXPT(0xD1), readXPT(0xD1))
        let ry = median3(readXPT(0x91), readXPT(0x91), readXPT(0x91))
        readXPT(0x80)
        pins.digitalWritePin(PIN_TCS, 1)
        pins.spiFrequency(LCD_SPI_HZ) // Restore 8MHz DMA clock for LCD

        if (swapXY) { let t = rx; rx = ry; ry = t }
        let px = Math.idiv((rx - calMinX) * _width, calMaxX - calMinX)
        let py = Math.idiv((ry - calMinY) * _height, calMaxY - calMinY)
        if (flipX) px = _width - 1 - px
        if (flipY) py = _height - 1 - py
        px = Math.max(0, Math.min(_width - 1, px))
        py = Math.max(0, Math.min(_height - 1, py))

        _lastPressed = true
        _lastX = px
        _lastY = py
        return [1, px, py]
    }

    /**
     * Returns true if the screen is currently touched (polls sensor)
     */
    //% block="is screen touched"
    //% group="Touch" weight=92
    export function isTouched(): boolean {
        return getTouch()[0] == 1
    }

    /**
     * Last touched X coordinate (0..width-1)
     */
    //% block="touch X"
    //% group="Touch" weight=90
    export function touchX(): number {
        return _lastX
    }

    /**
     * Last touched Y coordinate (0..height-1)
     */
    //% block="touch Y"
    //% group="Touch" weight=89
    export function touchY(): number {
        return _lastY
    }

    /**
     * Helper to check if point (px, py) is inside rectangle (x, y, w, h) with optional padding
     */
    //% block="point x %px y %py in rect x %x y %y w %w h %h pad %pad"
    //% pad.defl=0
    //% group="Touch" weight=85
    export function inRect(px: number, py: number, x: number, y: number, w: number, h: number, pad: number = 0): boolean {
        return px >= (x - pad) && px < (x + w + pad) && py >= (y - pad) && py < (y + h + pad)
    }

    /**
     * Run a 2-corner interactive touch calibration routine on screen
     */
    //% block="calibrate touch interactive"
    //% group="Touch" weight=65 advanced=true
    export function calibrateInteractive() {
        fillScreen(BLACK)
        drawText(20, 20, "TOUCH CALIBRATION", CYAN, 2)
        drawText(20, 50, "Tap the TOP-LEFT crosshair", WHITE, 1)
        drawLine(10, 20, 30, 20, YELLOW)
        drawLine(20, 10, 20, 30, YELLOW)

        let rawX1 = 0, rawY1 = 0
        while (true) {
            pins.spiFrequency(TOUCH_SPI_HZ)
            pins.digitalWritePin(PIN_TCS, 0)
            let z = readXPT(0xB1) + 4095 - readXPT(0xC1)
            if (z >= 450) {
                rawX1 = median3(readXPT(0xD1), readXPT(0xD1), readXPT(0xD1))
                rawY1 = median3(readXPT(0x91), readXPT(0x91), readXPT(0x91))
                readXPT(0x80)
                pins.digitalWritePin(PIN_TCS, 1)
                pins.spiFrequency(LCD_SPI_HZ)
                break
            }
            readXPT(0x80)
            pins.digitalWritePin(PIN_TCS, 1)
            pins.spiFrequency(LCD_SPI_HZ)
            basic.pause(20)
        }
        basic.pause(400)

        fillScreen(BLACK)
        drawText(20, 50, "Tap the BOTTOM-RIGHT crosshair", WHITE, 1)
        drawLine(_width - 30, _height - 20, _width - 10, _height - 20, YELLOW)
        drawLine(_width - 20, _height - 30, _width - 20, _height - 10, YELLOW)

        let rawX2 = 0, rawY2 = 0
        while (true) {
            pins.spiFrequency(TOUCH_SPI_HZ)
            pins.digitalWritePin(PIN_TCS, 0)
            let z = readXPT(0xB1) + 4095 - readXPT(0xC1)
            if (z >= 450) {
                rawX2 = median3(readXPT(0xD1), readXPT(0xD1), readXPT(0xD1))
                rawY2 = median3(readXPT(0x91), readXPT(0x91), readXPT(0x91))
                readXPT(0x80)
                pins.digitalWritePin(PIN_TCS, 1)
                pins.spiFrequency(LCD_SPI_HZ)
                break
            }
            readXPT(0x80)
            pins.digitalWritePin(PIN_TCS, 1)
            pins.spiFrequency(LCD_SPI_HZ)
            basic.pause(20)
        }

        // Auto-detect axis swap & direction from the two corners
        if (Math.abs(rawY2 - rawY1) > Math.abs(rawX2 - rawX1)) {
            swapXY = true
            let t1 = rawX1; rawX1 = rawY1; rawY1 = t1
            let t2 = rawX2; rawX2 = rawY2; rawY2 = t2
        } else {
            swapXY = false
        }
        flipX = (rawX2 < rawX1)
        flipY = (rawY2 < rawY1)
        calMinX = Math.min(rawX1, rawX2) - 120
        calMaxX = Math.max(rawX1, rawX2) + 120
        calMinY = Math.min(rawY1, rawY2) - 120
        calMaxY = Math.max(rawY1, rawY2) + 120

        fillScreen(BLACK)
        drawText(20, 100, "Calibration Saved!", GREEN, 2)
        basic.pause(600)
    }
}
