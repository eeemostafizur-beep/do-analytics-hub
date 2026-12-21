# DO Analytics Hub

A lightweight, fast web dashboard for uploading and analyzing Delivery Order (DO) Excel reports across multiple business units (e.g. `ALL.Net`, `Best Buy.Net`, `MKT.Net`).

## Features
- **Multi-Unit Excel / CSV Upload**: Drag-and-drop multiple `.xlsx`, `.xls`, or `.csv` files at once. Unit names, report dates, and summary/grand-total footer rows are detected automatically.
- **Smart Double-Count Protection**: Automatically identifies consolidated reports (`ALL.Net`) alongside sub-units (`Best Buy.Net`, `MKT.Net`) and computes the **Other Units Gap** (`ALL.Net − Sub-Units`).
- **Interactive Analytics**:
  - KPI scorecard (Gross DO, Sales Return, Delivery/DC, Net DO, Net Realization %, Negative Net DO SKU count)
  - Unit Performance Comparison, DO Value Waterfall, Top 12 NCGP Brand Groups (click to filter), and Company Code breakdown
  - Cross-Unit Comparison Matrix (by Brand, Company, Item Class, or SKU)
  - Sortable Brand/Class/Company Pivot with click-to-drill-down
  - Paginated Item Explorer with Excel (`.xlsx`) and CSV export
- **Local Persistence**: Uploaded reports are stored in your browser's `IndexedDB` so they stay loaded across refreshes.

## Run Locally
```powershell
python -m http.server 8080
```
Open `http://localhost:8080` in your browser. If the `DO Report/` folder is present in the workspace, click **Load Local DO Report Files** (or drag and drop your `.xlsx` files).

## Deploy to Render
This project includes `render.yaml` configured as a **Render Static Site** (free tier, zero build step). Push this repository to GitHub/GitLab and connect it in Render, or deploy via the Render MCP tool.
