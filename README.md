# ILC Robotix STL Pocketer

Aplicație web statică (100% client-side, GitHub Pages) realizată pentru **ILC Robotix** pentru **auto-lightening / pocketing** pe piese DXF de **FIRST Tech Challenge (FTC)**, FRC sau CNC.

Încarci unul sau mai multe fișiere `.dxf` în paralel (tab-uri separate), ajustezi parametrii individual sau sincronizat pe toate piesele și descarci instant:
- **DXF cu pocket-uri** (straturi separate: `OUTER`, `HOLES`, `POCKETS`)
- **STL 3D binar** în milimetri (mod **Through** sau **Blind**)

## Funcționalități
- **Lucru în paralel (tab-uri):** încarcă mai multe DXF-uri simultan (drag & drop sau buton), comută între ele, alege **Individual** vs **Toate (N)** sau apasă **Aplică pe toate**, plus export batch (**Toate DXF** / **Toate STL**).
- **Temă ILC Robotix** (`#5A2C2E` burgundy + `#B6B3D2` periwinkle) cu comutator **Dark / Light Mode**.
- **5 modele de pocketing:** `Adaptive Truss` (Delaunay stil *Lighten*), `Isogrid`, `Hex Grid`, `Rect Grid`, `Full Pocket`.
- **Materiale:** Aluminiu 6061, **Aluminiu 6082**, Policarbonat, Delrin/POM, Carbon Fiber, PLA, PETG.
- **Workflow desktop CAD:** bare dockate, splittere redimensionabile (`sidebar ↔ viewport` și `2D ↔ 3D`), buton **Reset viewport**, **Undo/Redo** (`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`), **dublu-click reset** pe fiecare slider, atenționări roșii persistente în colț și **salvare automată în `localStorage`**.

## Dezvoltare locală
```bash
npm install
npm run dev
npm run build
```
