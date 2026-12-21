# DO Analytics Hub

A full-stack web application for uploading, permanently retaining, and analyzing Delivery Order (DO) Excel reports across multiple business units (`ALL.Net`, `Best Buy.Net`, `MKT.Net`, etc.).

## Features
- **Permanent Excel File Retention (PostgreSQL)**: Every uploaded `.xlsx`, `.xls`, or `.csv` file (both the original workbook binary and parsed rows) is saved permanently in PostgreSQL. Download original Excel files anytime from the **Retained Excel Files** sidebar page.
- **Role-Based Accounts & Authentication**:
  - Dedicated **Super Admin** account (`rfl1125@rflgroupbd.com`)
  - Open **Create Account** sign-up for other team members
  - **User Management** panel for Super Admin / Admin to assign roles (`Super Admin`, `Admin`, `Analyst`, `Viewer`), disable accounts, create users, or reset passwords
- **Collapsible Sidebar Navigation**:
  - Overview & Charts
  - Unit Comparison (with automatic `Other Units Gap` reconciliation)
  - Brand & Class Pivot
  - Item Explorer (with Excel & CSV export)
  - Retained Excel Files Library
  - User Management (Admin / Super Admin)
