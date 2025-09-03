'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { Button } from './ui/button';

// Bayer matrices for ordered dithering
const BAYER_8x8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21]
];

const BAYER_4x4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5]
];

interface ProcessingOptions {
  threshold: number;
  particleSize: number;
  maximumCell: number;
  ditherValue: number;
  isBlackWhite: boolean;
  isGrayScale: boolean;
  isInverted: boolean;
  ditherType: 'bayer8' | 'bayer4';
  symbols: string;
  grayCharset: string;
  autoThreshold: boolean;
}

export default function ImageProcessor() {
  const [currentImage, setCurrentImage] = useState<HTMLImageElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [asciiOutput, setAsciiOutput] = useState<string>('');
  const [zoomLevel, setZoomLevel] = useState(1);
  const [options, setOptions] = useState<ProcessingOptions>({
    threshold: 180,
    particleSize: 12,
    maximumCell: 20000,
    ditherValue: 70,
    isBlackWhite: true,
    isGrayScale: false,
    isInverted: false,
    ditherType: 'bayer8',
    symbols: '@',
    grayCharset: '@%#*+=-:. ',
    autoThreshold: false
  });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const asciiPreRef = useRef<HTMLPreElement>(null);

  // Helper functions
  const clampInt = useCallback((v: number, min: number, max: number, def: number) => {
    const n = Math.round(v);
    return Number.isNaN(n) ? def : Math.min(max, Math.max(min, n));
  }, []);

  const clamp255 = useCallback((x: number) => {
    return x < 0 ? 0 : (x > 255 ? 255 : x);
  }, []);

  // Measure monospace cell aspect ratio
  const measureCell = useCallback((fontSize: number) => {
    const probe = document.createElement('span');
    probe.textContent = 'M';
    probe.style.cssText = `position:absolute;left:-9999px;top:-9999px;white-space:pre;` +
      `font:${fontSize}px/1 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Courier New', monospace;`;
    document.body.appendChild(probe);
    const w = probe.offsetWidth;
    const h = probe.offsetHeight;
    probe.remove();
    return { w, h, aspect: w / h };
  }, []);

  // Otsu auto-threshold calculation
  const otsuThreshold = useCallback((lums: Uint8Array) => {
    const hist = new Uint32Array(256);
    for (let v of lums) hist[v | 0]++;
    const total = lums.length;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0, wB = 0, varMax = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > varMax) {
        varMax = between;
        thr = t;
      }
    }
    return thr | 0;
  }, []);

  // ASCII Black/White conversion
  const convertAsciiBW = useCallback((img: HTMLImageElement) => {
    const maxCells = clampInt(options.maximumCell, 1000, 200000, 20000);
    const fontSize = clampInt(options.particleSize, 1, 48, 12);
    const { aspect: cellAspect } = measureCell(fontSize);
    
    let W = img.naturalWidth | 0;
    let H = img.naturalHeight | 0;
    const target = (W / H) / cellAspect;
    let cols = Math.max(1, Math.floor(Math.sqrt(maxCells * target)));
    let rows = Math.max(1, Math.floor(cols / target));
    while (cols * rows > maxCells) {
      cols--;
      rows = Math.max(1, Math.floor(cols / target));
    }

    if (!canvasRef.current) return '';

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    canvas.width = cols;
    canvas.height = rows;
    ctx.clearRect(0, 0, cols, rows);
    ctx.drawImage(img, 0, 0, cols, rows);
    const { data } = ctx.getImageData(0, 0, cols, rows);

    const L = new Uint8Array(cols * rows);
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      L[j] = a < 10 ? 0 : (0.2126 * r + 0.7152 * g + 0.0722 * b) | 0;
    }

    let T = options.threshold;
    if (options.autoThreshold) {
      T = otsuThreshold(L);
    }

    const dStrength = options.ditherValue / 100;
    const symbols = options.symbols || "@";
    const invert = options.isInverted;

    let out: string[] = [];
    const M = options.ditherType === 'bayer8' ? BAYER_8x8 : BAYER_4x4;
    const N = M.length;

    for (let y = 0; y < rows; y++) {
      let line: string[] = [];
      for (let x = 0; x < cols; x++) {
        let v = L[y * cols + x];
        const bias = ((M[y % N][x % N] / (N * N)) - 0.5) * (255 * dStrength);
        v = clamp255(v + bias);
        const white = invert ? (v < T) : (v >= T);
        if (white) {
          // Use different symbols based on intensity or random selection
          const symbolIndex = symbols.length > 1 ? Math.floor(Math.random() * symbols.length) : 0;
          line.push(symbols[symbolIndex] || symbols[0]);
        } else {
          line.push(' ');
        }
      }
      out.push(line.join(''));
    }

    return out.join('\n');
  }, [options, clampInt, measureCell, otsuThreshold, clamp255]);

  // ASCII Grayscale conversion
  const convertAsciiGray = useCallback((img: HTMLImageElement) => {
    const maxCells = clampInt(options.maximumCell, 1000, 200000, 20000);
    const fontSize = clampInt(options.particleSize, 1, 48, 12);
    const { aspect: cellAspect } = measureCell(fontSize);
    const charset = Array.from(new Set(options.grayCharset.split('')));
    const invert = options.isInverted;

    let W = img.naturalWidth | 0;
    let H = img.naturalHeight | 0;
    const target = (W / H) / cellAspect;
    let cols = Math.max(1, Math.floor(Math.sqrt(maxCells * target)));
    let rows = Math.max(1, Math.floor(cols / target));
    while (cols * rows > maxCells) {
      cols--;
      rows = Math.max(1, Math.floor(cols / target));
    }

    if (!canvasRef.current) return '';

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    canvas.width = cols;
    canvas.height = rows;
    ctx.clearRect(0, 0, cols, rows);
    ctx.drawImage(img, 0, 0, cols, rows);
    const { data } = ctx.getImageData(0, 0, cols, rows);

    const L = new Uint8Array(cols * rows);
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      L[j] = a < 10 ? 0 : (0.2126 * r + 0.7152 * g + 0.0722 * b) | 0;
    }

    const M = options.ditherType === 'bayer8' ? BAYER_8x8 : BAYER_4x4;
    const N = M.length;
    const levels = Math.max(1, charset.length - 1);

    const lines: string[] = [];
    for (let y = 0; y < rows; y++) {
      const segs: string[] = [];
      for (let x = 0; x < cols; x++) {
        const j = y * cols + x;
        let lv = L[j];
        const bias = (M[y % N][x % N] / (N * N) - 0.5) * (255 / (levels + 1));
        lv = clamp255(lv + bias);
        let idx = ((lv * levels + 127) / 255) | 0;
        if (invert) idx = levels - idx;
        segs.push(charset[idx] || ' ');
      }
      lines.push(segs.join(''));
    }

    return lines.join('\n');
  }, [options, clampInt, measureCell, clamp255]);

  // Process current image to ASCII
  const processCurrentImage = useCallback(() => {
    if (!currentImage) return;

    let ascii = '';
    if (options.isBlackWhite) {
      ascii = convertAsciiBW(currentImage);
    } else if (options.isGrayScale) {
      ascii = convertAsciiGray(currentImage);
    }

    setAsciiOutput(ascii);

    // Update the preview
    if (asciiPreRef.current) {
      asciiPreRef.current.style.fontSize = options.particleSize + 'px';
      asciiPreRef.current.style.lineHeight = '1';
      asciiPreRef.current.style.letterSpacing = '0';
      asciiPreRef.current.textContent = ascii;
    }
  }, [currentImage, options, convertAsciiBW, convertAsciiGray]);

  // Handle image loading
  const handleImageLoad = useCallback((file: File) => {
    const img = new Image();
    img.onload = () => {
      setCurrentImage(img);
    };
    img.src = URL.createObjectURL(file);
  }, []);

  // Process image whenever options or current image changes
  useEffect(() => {
    processCurrentImage();
  }, [processCurrentImage]);

  // Event handlers
  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    const files = Array.from(e.dataTransfer.files);
    const imageFile = files.find(file => file.type.startsWith('image/'));
    
    if (imageFile) {
      handleImageLoad(imageFile);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleImageLoad(file);
    }
  };

  const handleRandomize = () => {
    if (!currentImage) return;
    // Randomize symbols selection for black/white mode
    if (options.isBlackWhite && options.symbols.length > 1) {
      processCurrentImage();
    }
  };

  const updateOption = (key: keyof ProcessingOptions, value: any) => {
    setOptions(prev => ({ ...prev, [key]: value }));
  };

  const handleZoomIn = () => {
    setZoomLevel(prev => Math.min(prev * 1.2, 5));
  };

  const handleZoomOut = () => {
    setZoomLevel(prev => Math.max(prev / 1.2, 0.1));
  };

  const handleResetZoom = () => {
    setZoomLevel(1);
  };

  return (
    <div className="absolute h-[619px] left-6 top-7 w-[1090px]" style={{ fontFamily: 'Geist Mono, monospace' }}>
      {/* Preview Panel */}
      <div className="absolute bg-[#f1efef] left-0 overflow-hidden w-[619px] h-[619px] top-0">
        {/* Preview Header */}
        <div className="absolute bg-[#1e1e1e] h-[43px] left-[-1px] overflow-hidden top-0 w-[620px] flex items-center pl-3">
          <div className="text-[#ebeaea] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}>
            PREVIEW
          </div>
        </div>
        
        {/* Upload Area */}
        <div 
          className={`absolute left-4 right-4 top-12 bottom-4 flex items-center justify-center cursor-pointer transition-colors overflow-auto ${
            isDragging ? 'bg-blue-100' : currentImage ? 'bg-black' : ''
          }`}
          onClick={currentImage ? undefined : handleUploadClick}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <canvas 
            ref={canvasRef}
            className="hidden"
          />
          {currentImage ? (
            <div 
              className="flex items-center justify-center min-w-full min-h-full"
              style={{ 
                transform: `scale(${zoomLevel})`,
                transformOrigin: 'center',
                transition: 'transform 0.2s ease'
              }}
            >
              <pre 
                ref={asciiPreRef}
                className="text-white whitespace-pre text-center leading-none"
                style={{ 
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Courier New", monospace',
                  fontSize: options.particleSize + 'px',
                  lineHeight: '1',
                  letterSpacing: '0'
                }}
              >
                {asciiOutput}
              </pre>
            </div>
          ) : (
            <div className="text-[#645f5f] text-[12px] underline whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}>
              UPLOAD OR DRAG AND DROP IMAGE
            </div>
          )}
        </div>
        
        <input 
          ref={fileInputRef}
          type="file" 
          accept="image/*" 
          className="hidden"
          onChange={handleFileChange}
        />
        
        {/* Zoom Controls */}
        {currentImage && (
          <div className="absolute bottom-4 right-4 flex gap-2">
            <button
              onClick={handleZoomOut}
              className="w-8 h-8 bg-[#1e1e1e] text-white text-[16px] border-none cursor-pointer flex items-center justify-center"
              style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            >
              -
            </button>
            <button
              onClick={handleResetZoom}
              className="px-2 h-8 bg-[#1e1e1e] text-white text-[10px] border-none cursor-pointer flex items-center justify-center min-w-[40px]"
              style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            >
              {Math.round(zoomLevel * 100)}%
            </button>
            <button
              onClick={handleZoomIn}
              className="w-8 h-8 bg-[#1e1e1e] text-white text-[16px] border-none cursor-pointer flex items-center justify-center"
              style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            >
              +
            </button>
          </div>
        )}
        
        <div className="absolute text-[#645f5f] text-[12px] underline whitespace-nowrap top-[592px] left-[547px] cursor-pointer" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}>
          MAXIMIZE
        </div>
      </div>
      
      {/* Controls Panel */}
      <div className="absolute bg-[#f1efef] h-[619px] left-[652px] overflow-hidden top-0 w-[433px]">
        {/* Controls Header */}
        <div className="absolute bg-[#1e1e1e] h-[44px] left-0 overflow-hidden top-0 w-[438px] flex items-center pl-[15px]">
          <div className="text-white text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}>
            CONTROLS
          </div>
        </div>
        
        {/* Black/White and Gray Scale Toggle */}
        <div className="absolute left-3 top-[54px] flex gap-4">
          <button 
            className={`h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap ${
              options.isBlackWhite ? 'bg-[#1e1e1e] text-white' : 'bg-white text-[#1e1e1e]'
            }`}
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={() => {
              updateOption('isBlackWhite', true);
              updateOption('isGrayScale', false);
            }}
          >
            BLACK/WHITE
          </button>
          <button 
            className={`h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap ${
              options.isGrayScale ? 'bg-[#1e1e1e] text-white' : 'bg-white text-[#1e1e1e]'
            }`}
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={() => {
              updateOption('isGrayScale', true);
              updateOption('isBlackWhite', false);
            }}
          >
            GRAY SCALE
          </button>
        </div>
        
        {/* Font Size Slider */}
        <div className="absolute bg-white h-[53px] left-3 top-[117px] w-[408px] flex items-center justify-center">
          <div className="h-[29px] w-[369px] flex items-center gap-3 relative">
            <div className="text-[#1e1e1e] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              FONT SIZE
            </div>
            <div className="h-4 w-[150px] relative ml-[53px]">
              <div className="absolute bg-[#1e1e1e] h-4 left-0 top-0 w-[150px]"></div>
              <input
                type="range"
                min={1}
                max={48}
                value={options.particleSize}
                onChange={(e) => updateOption('particleSize', Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <div 
                className="absolute bg-white w-[10px] h-[10px] top-1/2 transform -translate-y-1/2 pointer-events-none"
                style={{ left: `${3 + ((options.particleSize - 1) / 47) * (150 - 16)}px` }}
              ></div>
            </div>
            <div className="text-[#1e1e1e] text-[22px] w-[27px] absolute right-0" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              {options.particleSize}
            </div>
          </div>
        </div>
        
        {/* Maximum Cell Slider */}
        <div className="absolute bg-white h-[53px] left-[13px] top-[180px] w-[408px] flex items-center justify-center">
          <div className="h-[29px] w-[369px] flex items-center gap-3 relative">
            <div className="text-[#1e1e1e] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              MAX CELLS
            </div>
            <div className="h-4 w-[150px] relative ml-[38px]">
              <div className="absolute bg-[#1e1e1e] h-4 left-0 top-0 w-[150px]"></div>
              <input
                type="range"
                min={1000}
                max={100000}
                value={options.maximumCell}
                onChange={(e) => updateOption('maximumCell', Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <div 
                className="absolute bg-white w-[10px] h-[10px] top-1/2 transform -translate-y-1/2 pointer-events-none"
                style={{ left: `${3 + ((options.maximumCell - 1000) / 99000) * (150 - 16)}px` }}
              ></div>
            </div>
            <div className="text-[#1e1e1e] text-[18px] w-[50px] absolute right-0" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              {Math.round(options.maximumCell / 1000)}k
            </div>
          </div>
        </div>
        
        {/* Bayer Algorithm Selection */}
        <div className="absolute left-3 top-[243px] flex gap-4">
          <button 
            className={`h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap ${
              options.ditherType === 'bayer8' ? 'bg-[#1e1e1e] text-white' : 'bg-white text-[#1e1e1e]'
            }`}
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={() => updateOption('ditherType', 'bayer8')}
          >
            BAYER(8*8)
          </button>
          <button 
            className={`h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap ${
              options.ditherType === 'bayer4' ? 'bg-[#1e1e1e] text-white' : 'bg-white text-[#1e1e1e]'
            }`}
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={() => updateOption('ditherType', 'bayer4')}
          >
            BAYER(4*4)
          </button>
        </div>
        
        {/* Dither Value Slider */}
        <div className="absolute bg-white h-[53px] left-[14px] top-[306px] w-[408px] flex items-center justify-center">
          <div className="h-[29px] w-[369px] flex items-center gap-3 relative">
            <div className="text-[#1e1e1e] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              DITHER VALUE
            </div>
            <div className="h-4 w-[150px] relative ml-[31px]">
              <div className="absolute bg-[#1e1e1e] h-4 left-0 top-0 w-[150px]"></div>
              <input
                type="range"
                min={0}
                max={100}
                value={options.ditherValue}
                onChange={(e) => updateOption('ditherValue', Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <div 
                className="absolute bg-white w-[10px] h-[10px] top-1/2 transform -translate-y-1/2 pointer-events-none"
                style={{ left: `${3 + (options.ditherValue / 100) * (150 - 16)}px` }}
              ></div>
            </div>
            <div className="text-[#1e1e1e] text-[22px] w-[27px] absolute right-0" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              {options.ditherValue}
            </div>
          </div>
        </div>
        
        {/* Symbols Section */}
        <div className="absolute bg-white h-[53px] left-[13px] top-[370px] w-[408px] flex items-center justify-between px-5">
          <div className="text-[#1e1e1e] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
            SYMBOLS
          </div>
          <input
            type="text"
            value={options.isBlackWhite ? options.symbols : options.grayCharset}
            onChange={(e) => {
              if (options.isBlackWhite) {
                updateOption('symbols', e.target.value || '@');
              } else {
                updateOption('grayCharset', e.target.value || '@%#*+=-:. ');
              }
            }}
            className="text-[#1e1e1e] text-[22px] bg-transparent border-none outline-none text-right w-24"
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}
            placeholder={options.isBlackWhite ? '@' : '@%#*+=-:. '}
          />
        </div>
        
        {/* Threshold Slider */}
        <div className="absolute bg-white h-[53px] left-[13px] top-[434px] w-[408px] flex items-center justify-center">
          <div className="h-[29px] w-[369px] flex items-center gap-3 relative">
            <div className="text-[#1e1e1e] text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              THRESHOLD
            </div>
            <div className="h-4 w-[150px] relative ml-[51px]">
              <div className="absolute bg-[#1e1e1e] h-4 left-0 top-0 w-[150px]"></div>
              <input
                type="range"
                min={0}
                max={255}
                value={options.threshold}
                onChange={(e) => updateOption('threshold', Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <div 
                className="absolute bg-white w-[10px] h-[10px] top-1/2 transform -translate-y-1/2 pointer-events-none"
                style={{ left: `${3 + (options.threshold / 255) * (150 - 16)}px` }}
              ></div>
            </div>
            <div className="text-[#1e1e1e] text-[22px] w-[35px] absolute right-0" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400, letterSpacing: '-0.22px' }}>
              {options.threshold}
            </div>
          </div>
        </div>
        
        {/* Invert and Randomize */}
        <div className="absolute left-[15px] top-[497px] flex gap-4">
          <button 
            className={`h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap ${
              !options.isInverted ? 'bg-[#1e1e1e] text-white' : 'bg-white text-[#1e1e1e]'
            }`}
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={() => updateOption('isInverted', !options.isInverted)}
          >
            INVERT
          </button>
          <button 
            className="h-[53px] w-[199px] flex items-center justify-center border-none cursor-pointer text-[22px] whitespace-nowrap bg-white text-[#1e1e1e]"
            style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}
            onClick={handleRandomize}
          >
            RANDOMIZE
          </button>
        </div>
        
        {/* Copy ASCII */}
        <button 
          className="absolute bg-[#1e1e1e] h-[52px] left-[15px] top-[558px] w-[408px] flex items-center justify-center border-none cursor-pointer"
          onClick={() => {
            if (asciiOutput) {
              navigator.clipboard.writeText(asciiOutput).catch(() => {
                // Fallback for older browsers
                const textArea = document.createElement('textarea');
                textArea.value = asciiOutput;
                document.body.appendChild(textArea);
                textArea.select();
                document.execCommand('copy');
                document.body.removeChild(textArea);
              });
            }
          }}
        >
          <div className="text-white text-[22px] whitespace-nowrap" style={{ fontFamily: 'Geist Mono, monospace', fontWeight: 400 }}>
            COPY ASCII
          </div>
        </button>
      </div>
    </div>
  );
}