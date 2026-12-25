# FTC DXF Pocketer

Aplicație web statică (100% client-side, gata de GitHub Pages) pentru **auto-lightening / pocketing** pe piese DXF de **FIRST Tech Challenge (FTC)**, FRC sau CNC.

Încarci un fișier `.dxf`, ajustezi parametrii de pocket și descarci instant:
- **DXF cu pocket-uri** (straturi separate: `OUTER`, `HOLES`, `POCKETS` — compatibil Onshape, Fusion 360, LightBurn, CAM)
- **STL 3D binar** în milimetri (suportă atât pocket-uri **Through**, cât și **Blind** cu adâncime personalizată)

## Funcționalități
- **Parser DXF real**: `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`, `POLYLINE` (cu bulge), `ELLIPSE`, `SPLINE`, auto-detectare unități (`mm` / `inch`), îmbinare automată segmente deschise și clasificare ierarhică contur exterior / găuri.
- **5 modele de pocketing**:
  - `Adaptive Truss` (triangulare Delaunay stil *Lighten* — nervurile se conectează direct între găuri și colțuri, cu arce uniforme în jurul decupajelor mari!)
  - `Isogrid` (triunghiuri echilaterale uniforme)
  - `Hex Grid` (fagure)
  - `Rect Grid` (dreptunghiuri CNC)
  - `Full Pocket` (contur continuu cu insule/bosaje păstrate în jurul găurilor)
- **Dublu-click pe orice slider** (sau pe eticheta lui) resetează instant parametrul la valoarea inițială.
- **Parametri compleți**: grosime placă, mod `Through`/`Blind` + adâncime, margine perete, margine găuri, lățime nervură (`rib`), dimensiune celulă, rază **Fillet CNC**, unghi rotație, offset X/Y, arie minimă pocket.
- **Previzualizare live**: **2D DXF** (pan/zoom, grilă mm, overlay zonă sigură, cote gabarit) + **3D STL** (Three.js cu `OrbitControls`, materiale PBR și wireframe) + mod **Split**.
- **Calcul greutate în timp real** pentru Aluminiu 6061, Policarbonat, Delrin/POM, Carbon Fiber, PLA și PETG.

## Dezvoltare locală
```bash
npm install
npm run dev
npm run build
```

## Deploy pe GitHub Pages
Repository-ul include workflow-ul [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) care construiește și publică automat aplicația la fiecare push pe branch-ul `main` (cu `base: './'` în `vite.config.ts`).
