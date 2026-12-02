# Ei-Ei-Ai User Guide

Ei-Ei-Ai is a browser-based studio for EggBot and EggDuino plotters. No Inkscape or desktop plugins are required—connect over USB (WebSerial in Chrome/Edge) and design, simulate, calibrate, and plot in one tab.

---

## 1. Quick Start

```sh
cd webui
npm install
npm run dev
```

Open the local URL shown by Vite in Chrome or Edge.

---

## 2. Settings Tab — Hardware Setup & Calibration

Before plotting on a real device, configure your machine in the **Settings** tab:

1. **Hardware Connection & Motor Axis Wiring:**
   - Click **Connect** in the top-right bar and select your EggBot / EggDuino USB serial port.
   - Use **Save Config** / **Load Config** in the top bar at any time to download or restore a JSON backup of all your settings, pens, egg dimensions, and plot speed across sessions.
   - Choose **Motor Axis Wiring**:
     - **Standard:** Motor 1 = Egg Rotation, Motor 2 = Pen Arm.
     - **Swapped:** Motor 2 = Egg Rotation, Motor 1 = Pen Arm.
2. **Motor Settings (Motor 1 & Motor 2):**
   - Set **Steps / Revolution** (typically `200` for 1.8° steppers) and **Microstepping** (`1` to `1/32` matching your CNC Shield jumpers).
   - Toggle **Invert motor direction** if an axis moves opposite to the expected direction.
   - Expand **GPIO Pinout Reference** to view or note your board's Step/Dir/Enable pins.
3. **Pen Servo & Trim:**
   - Adjust **Pen Up Position**, **Pen Down Position**, **Raise/Lower Delay (ms)**, and **Invert servo direction**.
   - Use **Test Pen Up** and **Test Pen Down** to verify clean nib contact on the egg.
4. **Machine Geometry & Arm Kinematics:**
   - Select **herbert_b1 (3D Printed EggDuino)**, **Original EggBot**, or **Custom** to set arm length, pivot height, and chuck/tailstock cup diameters.
5. **Manual Control & Jogging:**
   - Select a step/angle increment (`1 step` to `360°`) and use **Egg -/+** and **Arm -/+** to position the pen arm centered on top of the egg's equator.
   - Click **Set Home (0,0)** to establish the park reference.

> **Important:** Always park the pen **up** on top of the equator `(0, 0)` before starting a print. The WebUI automatically returns the pen arm to `(0, 0)` after every print and abort.

---

## 3. Main Tab — Design, Simulate & Plot

1. **Artwork & Layers:**
   - **Load SVG:** Import any clean vector SVG. Calibration patterns (`test-equator-line.svg`, `test-meridian-lines.svg`, etc.) live in `designs/`, and themed collections live in `designs/easter/`, `designs/xmas/` (sized for the `60 mm` Sphere preset), and `designs/general/`.
   - **+ Text / + Graphic:** Add editable vector text layers (choosing from **Sans**, **Serif**, **Mono**, or **Script** stroke fonts) or geometric stamps.
   - **Layers & Selected Layer Editor:** Select any layer to show/hide, reorder, delete, or edit it live—including **Text**, **Font**, **Size**, **Color** (pen or custom), **X / Y**, **Rotate (°)**, and **Mirror H / V**.
   - **✨ AI Prompt:** Generates a tailored prompt containing your exact egg/ball dimensions, safe latitude bounds, machine limits, and pen tip widths so you can ask any AI chat to generate a plot-ready SVG.
   - **All Layers · Surface Placement (`Move X/Y (°)`, `Scale (%)`, `Rotate (°)`):** Fine-tune placement of the entire layered composition on the egg/sphere surface.
2. **Egg / Ball Dimensions:**
   - Pick **Chicken Egg**, **Duck Egg**, **Sphere / Ball**, or **Custom**, and set Height, Diameter, and Latitude Range.
   - Toggle **Flip egg 180° in mount** if you clamped the pointed end into the left motor chuck.
3. **Pens & Colors:**
   - Select your primary pen and set its **Tip Width (mm)**, **Pen Fill Algorithm** (`Outline Only`, `Parallel Hatch`, `Cross-Hatch`, or `Concentric / Spiral`), and **Hatch Angle (°)**.
   - Uncheck **Use single pen for all SVG colors** to assign different pens (each with its own nib width, fill algorithm, and hatch angle) to different SVG colors—multi-pen jobs pause automatically for pen swaps.
4. **Processing Algorithms:**
   - Keep **Spherical / egg distortion compensation** and **Minimize pen-up travel (2-opt)** enabled for clean, fast plots.
5. **Two-Step 3D Preview:**
   - **1. Surface Projection:** Drag to spin the egg and verify placement.
   - **2. Virtual Eggbot Simulator:** Watch the full 3D machine execute the processed motor/servo commands with physical pen-tip contact and spring-pressure line widening. Adjust simulation speed (`0.25×`–`50×`), scrub the timeline, or click **Export 3D PNG** / **Export Flat PNG**.
6. **Hardware Execution:**
   - Click **Send to Hardware** to start plotting.
   - Adjust the **Plot Speed** slider (`0.10×`–`5.00×`) **live during the print** to tune ink flow and motor smoothness.
   - Use **Pause / Resume** or **Abort** at any time; Abort stops motion, raises the pen, and returns to `(0, 0)`.
