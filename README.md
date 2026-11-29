# DIANE Clothing Shop

A web-based clothing shop with Customer, Admin, and Rider portals, integrated with Supabase for backend services and database management.

## Project Overview

DIANE Clothing Shop is an online clothing shop designed to provide customers with a convenient shopping experience while allowing administrators and riders to manage their respective responsibilities.

The system includes product browsing, shopping cart, checkout, demo payment processing, customer reviews, order management, and Virtual Try-On.

## System Features

### Customer Portal
- Browse available clothing products.
- View product details and available product images.
- Add products to the shopping cart.
- Proceed with checkout and place orders.
- Use GCash and Maya demo payment options.
- View order information and status.
- Confirm received orders.
- Submit customer reviews.
- Access the Virtual Try-On feature.

### Admin Portal
- Access the administrative dashboard.
- Manage clothing products.
- Manage customer orders.
- Update order statuses.
- Manage rider accounts.
- Monitor system transactions and customer activities.

### Rider Portal
- Access assigned delivery information.
- View delivery-related order details.
- Confirm completed deliveries by updating the delivery status to Delivered.

### Virtual Try-On
- Access the live camera-based Virtual Try-On feature.
- Use body and pose tracking for garment positioning.
- Preview supported clothing products through the camera.

## Technologies Used

- React 19
- TypeScript
- Vite
- Tailwind CSS 4
- Supabase
- Supabase Authentication
- Supabase Database
- Supabase Storage
- MediaPipe Tasks Vision
- Capacitor 8
- Lucide React

## System Requirements

Before installing the project, prepare the following:

- Node.js
- pnpm package manager
- Visual Studio Code or another code editor
- Internet connection
- Existing DIANE Supabase project credentials

## Installation and Setup

### 1. Clone the Repository

```bash
git clone https://github.com/SARRAGA-ALYSSA03/DIANE-Clothing-Shop-Final-2026.git
```

### 2. Open the Project Folder

```bash
cd DIANE-Clothing-Shop-Final-2026
```

Open the folder using Visual Studio Code.

### 3. Install Dependencies

```bash
pnpm install
```

### 4. Configure Supabase

The system continues to use its existing Supabase project.

Supabase configuration is located in:

`utils/supabase/info.tsx`

The project also supports environment variables:

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
```

Use the actual Supabase project URL and public anonymous key.

**Security Reminder:** Never expose the Supabase service-role key in frontend code or Vite environment variables.

Do not create a new Supabase project or database schema when setting up this existing system.

### 5. Run the Development Server

```bash
pnpm dev
```

Open the local URL displayed in the terminal to access the application.

### 6. Build for Production

```bash
pnpm build
```

The production build will be generated in the `dist` directory.

To preview the production build locally:

```bash
pnpm preview
```

## Supabase Configuration

The application uses the existing Supabase project for authentication, database operations, and storage.

The project does not require creating a new Supabase project, tables, or migrations as part of the standard setup.

### Admin Rider Management Function

The Admin Rider Management feature requires deployment of the existing Supabase Edge Function.

From the project root, run:

```bash
supabase login
```

Then deploy the function:

```bash
supabase functions deploy admin-riders --project-ref uudsfidmqmtioahmxuve
```

The Edge Function must have the required server-side Supabase environment variables, including the service-role key, configured securely.

Do not place the service-role key in frontend code.

## Important Notes and Limitations

- GCash and Maya are demonstration payment options for academic project purposes. They are not connected to real payment gateway processing.
- Live camera access requires HTTPS or localhost.
- An ordinary HTTP LAN address does not provide the secure camera context required by browsers.
- Back and side product views depend on separately uploaded product images. Missing views are not automatically duplicated.
- Cart color selection is currently browser-side only.
- Some rider account management operations require the Admin Rider Management Edge Function to be deployed.
- The system uses the existing Supabase database and configuration.

## Repository Structure

```text
DIANE-Clothing-Shop-Final-2026/
│
├── .figma/
├── .vscode/
├── android/
├── docs/
├── public/
├── src/
├── supabase/
├── utils/
│   └── supabase/
│
├── DIANE_FINAL_UPDATE_GUIDE.md
├── capacitor.config.ts
├── index.html
├── package.json
├── package-lock.json
├── pnpm-lock.yaml
├── tsconfig.json
└── vite.config.ts
```

## Repository

GitHub Repository:

https://github.com/SARRAGA-ALYSSA03/DIANE-Clothing-Shop-Final-2026

## Project Purpose

DIANE Clothing Shop was developed as an academic project to demonstrate the implementation of a web-based clothing shop with integrated customer shopping, administrative management, delivery operations, online database services, and Virtual Try-On functionality.
