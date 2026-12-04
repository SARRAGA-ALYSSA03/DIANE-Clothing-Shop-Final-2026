# DIANE Clothing Shop

A web-based clothing shop with Customer, Admin, and Rider portals, a live camera Virtual Try-On, and an Android app build, integrated with Supabase for backend services and database management.

**Developed by:** Lee Diane Manto, Ritchelyn Roquero, and Alyssa Sarraga
BS Information Technology, ACLC College of Mandaue

## Live System and APK

- **Android APK:** download `app-debug.apk` from the [Releases page](https://github.com/SARRAGA-ALYSSA03/DIANE-Clothing-Shop-Final-2026/releases).
- **Web version:** run locally with the steps in [Installation and Setup](#installation-and-setup).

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

### Live Virtual Try-On
- Opens from a product's details page using the device camera.
- On-device pose tracking with MediaPipe Pose Landmarker; no camera image is uploaded.
- Measures each product's transparent try-on image and fits it to the wearer's shoulders, waist, and hips.
- Supports tops, outerwear, dresses, pants, shorts, and skirts.
- Smooths landmark noise to reduce shaking, and keeps the garment in place during brief tracking loss.
- For tops and outerwear, only the shoulders need to be visible (for example, when seated at a desk).
- Shows the shopper's hands in front of the garment when they cross the body.
- Zoom controls from "Full" (whole camera frame) up to 2x.
- The try-on stays open when switching browser tabs and resumes tracking on return.

**How to use:** open a product with a try-on image, select **Live Virtual Try-On**, press **Start Camera**, allow camera access, and stand 2 to 3 steps back in good lighting so your shoulders (and hips, for bottoms and dresses) are visible.

## Technologies Used

- React 19
- TypeScript
- Vite
- Tailwind CSS 4
- Supabase
- Supabase Authentication
- Supabase Database
- Supabase Storage
- MediaPipe Tasks Vision (Pose Landmarker)
- Capacitor 8
- Lucide React

## System Requirements

Before installing the project, prepare the following:

- Node.js
- pnpm or npm package manager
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

If you use npm instead of pnpm, run `npm install`, and use `npm run dev` and `npm run build` in the steps below.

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

## Build the Android APK

The Android app is built with Capacitor 8 from the same web code. You need Android Studio (with the Android SDK) installed.

1. Build the web app:

```bash
npm run build
```

2. Copy the build into the Android project:

```bash
npx cap sync android
```

3. Build the APK, either from the command line:

```bash
cd android
.\gradlew assembleDebug
```

or in Android Studio: run `npx cap open android`, wait for Gradle sync, then choose **Build > Generate App Bundles or APKs > Generate APKs**.

4. The APK is created at `android/app/build/outputs/apk/debug/app-debug.apk`. Copy it to an Android phone, allow installing unknown apps, and install it.

The app requests camera permission when the Live Virtual Try-On starts. An internet connection is needed for Supabase and to download the pose tracking model on first use.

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
- Live camera access requires HTTPS, localhost, or the Android app.
- An ordinary HTTP LAN address does not provide the secure camera context required by browsers.
- The Live Virtual Try-On is a 2D overlay of the product image, not 3D cloth simulation. Sleeves do not follow raised arms.
- Try-on tracking is less stable in dim light or when the body is partly hidden.
- Try-on sizing comes from camera proportions, not real body measurements, so it cannot recommend an exact size.
- Try-on images must be transparent PNG cut-outs. An image with a solid background shows as a rectangle.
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

DIANE Clothing Shop was developed by Lee Diane Manto, Ritchelyn Roquero, and Alyssa Sarraga as an academic project to demonstrate the implementation of a web-based clothing shop with integrated customer shopping, administrative management, delivery operations, online database services, and Virtual Try-On functionality.
