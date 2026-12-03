import { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Bell,
  ChevronDown,
  CircleDollarSign,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Plus,
  Search,
  ShoppingBag,
  Star,
  Truck,
  UserRound,
  X,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ProductManager } from "../components/admin/ProductManager";
import { RiderManager } from "../components/admin/RiderManager";
import { Brand } from "../components/common/Brand";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateView";
import { useAuth } from "../contexts/AuthContext";
import { peso, philippineDate } from "../lib/format";
import { supabase } from "../lib/supabase";
import {
  assignOrderRider,
  getProductReviews,
  listAdminData,
  updateAdminOrder,
} from "../services/commerce";
import type { Order, Product, ProductReview, Profile } from "../types/commerce";

type AdminSection =
  | "Dashboard"
  | "Products"
  | "Add Product"
  | "Orders"
  | "Customers"
  | "Riders"
  | "Payments"
  | "Reviews"
  | "Reports"
  | "Users";

const nav = [
  ["Dashboard", LayoutDashboard],
  ["Products", Package],
  ["Add Product", Plus],
  ["Orders", ShoppingBag],
  ["Customers", Users],
  ["Riders", Truck],
  ["Payments", CreditCard],
  ["Reviews", Star],
  ["Reports", BarChart3],
  ["Users", UserRound],
] as const;

export function AdminApp({
  onLogout,
}: {
  onLogout: () => Promise<void>;
}) {
  const { profile } = useAuth();
  const [section, setSection] = useState<AdminSection>(() => {
    const allowed: AdminSection[] = ["Dashboard", "Products", "Add Product", "Orders", "Customers", "Riders", "Payments", "Reviews", "Reports", "Users"];
    try {
      const saved = localStorage.getItem(`diane-admin-section:${profile?.id ?? "account"}`);
      if (saved && allowed.includes(saved as AdminSection)) return saved as AdminSection;
    } catch { /* Use the default section when storage is unavailable. */ }
    return "Dashboard";
  });

  useEffect(() => {
    try {
      localStorage.setItem(`diane-admin-section:${profile?.id ?? "account"}`, section);
    } catch { /* Page persistence is optional; admin operations remain available. */ }
  }, [section, profile?.id]);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [customers, setCustomers] = useState<Profile[]>([]);
  const [riders, setRiders] = useState<Profile[]>([]);
  const [reviews, setReviews] = useState<Array<ProductReview & { product: Product }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [notice, setNotice] = useState("");

  // Keep the mobile navigation drawer self-contained and dismissible.
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [mobileMenuOpen]);

  // If the viewport becomes desktop-sized while the drawer is open, close it.
  useEffect(() => {
    const media = window.matchMedia("(max-width: 780px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (!event.matches) setMobileMenuOpen(false);
    };
    media.addEventListener("change", handleViewportChange);
    return () => media.removeEventListener("change", handleViewportChange);
  }, []);

  const load = async () => {
    setLoading(true);
    const data = await listAdminData();
    setProducts(data.products);
    setOrders(data.orders);
    setCustomers(data.customers);
    setRiders(data.riders);
    if (!data.error) {
      const reviewResults = await Promise.all(
        data.products.map(async (product) => ({
          product,
          result: await getProductReviews(product.id),
        })),
      );
      setReviews(
        reviewResults.flatMap(({ product, result }) =>
          result.data.map((review) => ({ ...review, product })),
        ),
      );
    }
    setError(data.error?.message ?? "");
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const channel = supabase
      .channel("diane-admin-operations")
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => void load())
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "products" },
        () => void load(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles" },
        () => void load(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
    // Admin operations share one live channel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const delivered = orders.filter((order) => order.status === "Delivered");
  const revenue = delivered.reduce((sum, order) => sum + Number(order.total), 0);
  const statusCount = (status: string) => orders.filter((order) => order.status === status).length;
  const filteredOrders = useMemo(
    () =>
      orders.filter((order) =>
        `${order.id} ${order.full_name} ${order.status}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    [orders, query],
  );

  // Search across the records already loaded for the admin dashboard.
  const searchResults = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];

    return [
      ...orders
        .filter((order) =>
          `${order.id} ${order.full_name} ${order.status} ${order.payment_method} ${order.payment_status}`
            .toLowerCase()
            .includes(term),
        )
        .map((order) => ({
          key: `order-${order.id}`,
          title: `Order #${order.id.slice(0, 8).toUpperCase()}`,
          detail: `${order.full_name} · ${order.status}`,
          section: "Orders" as AdminSection,
        })),
      ...products
        .filter((product) =>
          `${product.name} ${product.category ?? ""} ${product.id}`.toLowerCase().includes(term),
        )
        .map((product) => ({
          key: `product-${product.id}`,
          title: product.name,
          detail: `Product · ${product.category ?? "Uncategorized"}`,
          section: "Products" as AdminSection,
        })),
      ...customers
        .filter((person) =>
          `${person.name} ${person.email} ${person.phone ?? ""}`.toLowerCase().includes(term),
        )
        .map((person) => ({
          key: `customer-${person.id}`,
          title: person.name,
          detail: `Customer · ${person.email}`,
          section: "Customers" as AdminSection,
        })),
      ...riders
        .filter((person) =>
          `${person.name} ${person.email} ${person.phone ?? ""}`.toLowerCase().includes(term),
        )
        .map((person) => ({
          key: `rider-${person.id}`,
          title: person.name,
          detail: `Rider · ${person.email}`,
          section: "Riders" as AdminSection,
        })),
    ].slice(0, 8);
  }, [query, orders, products, customers, riders]);

  // Notifications are based on current Supabase-backed admin records, not demo data.
  const notifications = useMemo(() => {
    const items = [
      ...orders
        .filter((order) => order.status === "Processing")
        .map((order) => ({
          key: `processing-${order.id}`,
          title: "Order needs review",
          detail: `Order #${order.id.slice(0, 8).toUpperCase()} · ${order.full_name}`,
          section: "Orders" as AdminSection,
        })),
      ...orders
        .filter((order) => {
          const payment = String(order.payment_status ?? "").toLowerCase();
          return payment === "pending" || payment === "unpaid";
        })
        .map((order) => ({
          key: `payment-${order.id}`,
          title: "Payment pending",
          detail: `Order #${order.id.slice(0, 8).toUpperCase()} · ${order.payment_method}`,
          section: "Payments" as AdminSection,
        })),
      ...products
        .filter((product) => Number(product.stock) < 5)
        .map((product) => ({
          key: `stock-${product.id}`,
          title: "Low product stock",
          detail: `${product.name} · ${product.stock} left`,
          section: "Products" as AdminSection,
        })),
      ...orders
        .filter((order) => order.status === "Out for Delivery")
        .map((order) => ({
          key: `delivery-${order.id}`,
          title: "Order out for delivery",
          detail: `Order #${order.id.slice(0, 8).toUpperCase()} · ${order.full_name}`,
          section: "Orders" as AdminSection,
        })),
    ];
    return items.slice(0, 8);
  }, [orders, products]);

  const handleLogout = async () => {
    setAccountMenuOpen(false);
    setMobileMenuOpen(false);
    try {
      await onLogout();
    } catch (error) {
      setNotice(error instanceof Error ? `Unable to sign out: ${error.message}` : "Unable to sign out. Please try again.");
    }
  };

  return (
    <div className={`admin-app ${collapsed ? "admin-app--collapsed" : ""} ${mobileMenuOpen ? "admin-app--mobile-open" : ""}`}>
      {mobileMenuOpen && (
        <button
          type="button"
          className="admin-mobile-backdrop"
          aria-label="Close admin navigation"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}
      <aside className="admin-sidebar" id="admin-navigation-drawer" aria-label="Admin navigation">
        <div className="admin-brand">
          <Brand light />
        </div>
        <button
          type="button"
          className="collapse-button"
          onClick={() => {
            if (window.matchMedia("(max-width: 780px)").matches) setMobileMenuOpen(false);
            else setCollapsed((value) => !value);
          }}
          aria-label={mobileMenuOpen ? "Close admin menu" : "Collapse admin sidebar"}
          aria-expanded={mobileMenuOpen}
        >
          {mobileMenuOpen ? <X size={19} /> : <Menu size={19} />}
        </button>
        <nav id="admin-navigation">
          {nav.map(([label, Icon]) => (
            <button
              key={label}
              className={section === label ? "active" : ""}
              onClick={() => {
                setSection(label);
                setMobileMenuOpen(false);
                setAccountMenuOpen(false);
                setNotificationOpen(false);
              }}
            >
              <Icon size={19} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="admin-sidebar__footer">
          <div className="admin-avatar">{profile?.name?.slice(0, 1) || "A"}</div>
          <div>
            <strong>{profile?.name || "Administrator"}</strong>
            <span>Store admin</span>
          </div>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <button
            type="button"
            className="admin-mobile-menu-button"
            aria-label="Open admin menu"
            aria-controls="admin-navigation-drawer"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(true)}
          >
            <Menu size={21} />
          </button>
          <div>
            <span>DIANE / {section.toUpperCase()}</span>
            <h1>{section}</h1>
          </div>
          <div className="admin-topbar__actions">
            <div className="admin-search-wrap" style={{ position: "relative" }}>
              <label>
                <Search size={17} />
                <input
                  type="search"
                  aria-label="Search store records"
                  placeholder="Search store records"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onFocus={() => setNotificationOpen(false)}
                />
              </label>
              {query.trim() && (
                <div
                  className="admin-search-results"
                  role="listbox"
                  aria-label="Search results"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 8px)",
                    right: 0,
                    zIndex: 30,
                    width: "min(360px, 86vw)",
                    maxHeight: 360,
                    overflowY: "auto",
                    background: "#fff",
                    border: "1px solid #deded8",
                    boxShadow: "0 12px 30px rgba(0,0,0,.12)",
                    padding: 8,
                  }}
                >
                  {searchResults.length ? searchResults.map((result) => (
                    <button
                      key={result.key}
                      type="button"
                      role="option"
                      aria-selected={false}
                      onClick={() => {
                        setSection(result.section);
                        setQuery("");
                        setMobileMenuOpen(false);
                      }}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        border: 0,
                        background: "transparent",
                        padding: "10px 12px",
                        cursor: "pointer",
                        color: "#171717",
                      }}
                    >
                      <strong style={{ display: "block", fontSize: 13 }}>{result.title}</strong>
                      <span style={{ display: "block", marginTop: 3, fontSize: 11, color: "#777" }}>{result.detail}</span>
                    </button>
                  )) : (
                    <p style={{ margin: 0, padding: 12, fontSize: 12, color: "#777" }}>
                      No matching store records found.
                    </p>
                  )}
                </div>
              )}
            </div>
            <div className="admin-notification-wrap" style={{ position: "relative" }}>
              <button
                type="button"
                className="icon-button"
                aria-label="Admin notifications"
                aria-haspopup="true"
                aria-expanded={notificationOpen}
                onClick={() => {
                  setNotificationOpen((open) => !open);
                  setQuery("");
                  setAccountMenuOpen(false);
                }}
              >
                <Bell size={19} />
                {notifications.length > 0 && (
                  <span
                    aria-label={`${notifications.length} notifications`}
                    style={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      minWidth: 15,
                      height: 15,
                      borderRadius: 99,
                      background: "#a52b2b",
                      color: "#fff",
                      fontSize: 9,
                      lineHeight: "15px",
                      textAlign: "center",
                      padding: "0 3px",
                    }}
                  >
                    {notifications.length}
                  </span>
                )}
              </button>
              {notificationOpen && (
                <div
                  className="admin-notification-panel"
                  role="dialog"
                  aria-label="Admin notifications"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 10px)",
                    right: 0,
                    zIndex: 35,
                    width: "min(340px, 86vw)",
                    maxHeight: 380,
                    overflowY: "auto",
                    background: "#fff",
                    border: "1px solid #deded8",
                    boxShadow: "0 12px 30px rgba(0,0,0,.14)",
                    padding: 16,
                    color: "#171717",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
                    <strong style={{ fontSize: 14 }}>Notifications</strong>
                    <button
                      type="button"
                      aria-label="Close notifications"
                      onClick={() => setNotificationOpen(false)}
                      style={{ border: 0, background: "transparent", cursor: "pointer", fontSize: 20, lineHeight: 1 }}
                    >
                      ×
                    </button>
                  </div>
                  {notifications.length ? notifications.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setSection(item.section);
                        setNotificationOpen(false);
                      }}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        border: 0,
                        borderTop: "1px solid #eee",
                        background: "transparent",
                        padding: "11px 2px",
                        cursor: "pointer",
                        color: "#171717",
                      }}
                    >
                      <strong style={{ display: "block", fontSize: 12 }}>{item.title}</strong>
                      <span style={{ display: "block", marginTop: 3, fontSize: 11, color: "#777" }}>{item.detail}</span>
                    </button>
                  )) : (
                    <p style={{ margin: 0, padding: "12px 0", fontSize: 12, color: "#777" }}>
                      You're all caught up. No admin notifications right now.
                    </p>
                  )}
                </div>
              )}
            </div>
            <div className={`admin-account-wrap ${accountMenuOpen ? "is-open" : ""}`}>
              <button
                className="admin-account"
                type="button"
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                onClick={() => setAccountMenuOpen((open) => !open)}
              >
                {profile?.name || "Admin"} <ChevronDown size={14} />
              </button>
              {accountMenuOpen && (
                <>
                  <button
                    className="admin-account-dismiss"
                    aria-label="Close account menu"
                    onClick={() => setAccountMenuOpen(false)}
                  />
                  <div className="admin-account-menu" role="menu">
                    <div className="admin-account-menu__identity">
                      <strong>{profile?.name || "Administrator"}</strong>
                      <span>Store admin</span>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleLogout()}
                    >
                      <LogOut size={16} /> Log Out
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {loading && <LoadingState label="Loading live store operations" />}
        {error && <ErrorState message={error} />}

        {!loading && !error && section === "Dashboard" && (
          <>
            <section className="admin-welcome">
              <div>
                <span className="eyebrow">STORE OVERVIEW</span>
                <h2>Good day, {profile?.name?.split(" ")[0] || "Admin"}.</h2>
                <p>A live view of DIANE commerce and delivery operations.</p>
              </div>
              <span>{philippineDate.format(new Date())}</span>
            </section>
            <section className="admin-stat-grid">
              {(
                [
                  {
                    label: "Total revenue",
                    value: peso.format(revenue),
                    icon: CircleDollarSign,
                    note: `${delivered.length} delivered orders`,
                  },
                  {
                    label: "Total orders",
                    value: orders.length,
                    icon: ShoppingBag,
                    note: `${statusCount("Processing")} need review`,
                  },
                  {
                    label: "Products",
                    value: products.length,
                    icon: Package,
                    note: `${products.filter((p) => p.stock < 5).length} low stock`,
                  },
                  {
                    label: "Customers",
                    value: customers.length,
                    icon: Users,
                    note: "Registered customer accounts",
                  },
                ] satisfies Array<{
                  label: string;
                  value: string | number;
                  icon: LucideIcon;
                  note: string;
                }>
              ).map(({ label, value, icon: Icon, note }) => (
                <article key={label}>
                  <div>
                    <span>{label}</span>
                    <Icon size={18} />
                  </div>
                  <strong>{value}</strong>
                  <p>{note}</p>
                </article>
              ))}
            </section>
            <section className="admin-dashboard-grid">
              <article className="admin-panel order-overview">
                <div className="panel-title">
                  <div>
                    <span className="eyebrow">FULFILMENT</span>
                    <h2>Order overview</h2>
                  </div>
                </div>
                <div className="status-bars">
                  {["Processing", "Confirmed", "Shipped", "Out for Delivery", "Delivered"].map(
                    (status) => (
                      <div key={status}>
                        <span>{status}</span>
                        <div>
                          <i
                            style={{
                              width: `${orders.length ? Math.max(4, (statusCount(status) / orders.length) * 100) : 0}%`,
                            }}
                          />
                        </div>
                        <strong>{statusCount(status)}</strong>
                      </div>
                    ),
                  )}
                </div>
              </article>
              <article className="admin-panel rider-summary">
                <div className="panel-title">
                  <div>
                    <span className="eyebrow">LOGISTICS</span>
                    <h2>Rider network</h2>
                  </div>
                </div>
                <strong>{riders.length}</strong>
                <p>registered delivery partners</p>
                <div>
                  <span>Active riders</span>
                  <b>{riders.filter((r) => r.active !== false).length}</b>
                </div>
                <div>
                  <span>Out for delivery</span>
                  <b>{statusCount("Out for Delivery")}</b>
                </div>
              </article>
            </section>
            <OrderTable orders={orders.slice(0, 8)} riders={riders} onUpdated={load} onNotice={setNotice} />
          </>
        )}

        {!loading && !error && section === "Orders" && (
          <OrderTable orders={filteredOrders} riders={riders} onUpdated={load} onNotice={setNotice} full />
        )}

        {!loading && !error && (section === "Products" || section === "Add Product") && (
          <ProductManager
            products={products}
            initialCreate={section === "Add Product"}
            onRefresh={load}
          />
        )}

        {!loading && !error && section === "Customers" && (
          <PeopleTable title="Customers" people={customers} />
        )}
        {!loading && !error && section === "Riders" && (
          <RiderManager riders={riders} onRefresh={load} search={query} />
        )}

        {!loading && !error && section === "Payments" && (
          <DataSection title="Order payment statuses" count={orders.length}>
            <p className="field-help">This screen displays the payment status recorded on each order. GCash and Maya are simulated school-project demo payments; no real wallet transfer or payment-proof review is performed here.</p>
            <article className="admin-panel admin-table-panel">
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Customer</th>
                      <th>Method</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((order) => (
                      <tr key={order.id}>
                        <td>#{order.id}</td>
                        <td>{order.full_name}</td>
                        <td>{order.payment_method}</td>
                        <td>
                          <strong>{order.payment_status}</strong>
                        </td>
                        <td>{peso.format(order.total)}</td>
                        <td>{philippineDate.format(new Date(order.created_at))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          </DataSection>
        )}

        {!loading && !error && section === "Reviews" && (
          <DataSection title="Customer reviews" count={reviews.length}>
            {reviews.length === 0 ? (
              <EmptyState
                title="No reviews available"
                body="Verified product reviews will appear here."
              />
            ) : (
              <div className="admin-review-list">
                {reviews.map((review, index) => (
                  <article key={review.id ?? index}>
                    <div>
                      <span>{review.product.name}</span>
                      <strong>{review.rating} / 5</strong>
                    </div>
                    <h3>{review.display_name || review.customer_name || review.reviewer_name || "DIANE Customer"}</h3>
                    <p>{review.comment}</p>
                    <small>
                      {review.created_at || review.review_date
                        ? philippineDate.format(new Date(review.created_at || review.review_date!))
                        : "Date unavailable"}
                    </small>
                  </article>
                ))}
              </div>
            )}
          </DataSection>
        )}

        {!loading && !error && section === "Reports" && (
          <DataSection title="Commerce reports" count={orders.length}>
            <div className="report-grid">
              <article>
                <span>DELIVERED REVENUE</span>
                <strong>{peso.format(revenue)}</strong>
                <p>Excludes pending and cancelled orders.</p>
              </article>
              <article>
                <span>AVERAGE ORDER</span>
                <strong>
                  {peso.format(
                    orders.length
                      ? orders.reduce((sum, order) => sum + Number(order.total), 0) / orders.length
                      : 0,
                  )}
                </strong>
                <p>Across all recorded orders.</p>
              </article>
              <article>
                <span>DELIVERY RATE</span>
                <strong>
                  {orders.length ? Math.round((delivered.length / orders.length) * 100) : 0}%
                </strong>
                <p>{delivered.length} successfully delivered.</p>
              </article>
              <article>
                <span>CANCELLATION RATE</span>
                <strong>
                  {orders.length ? Math.round((statusCount("Cancelled") / orders.length) * 100) : 0}
                  %
                </strong>
                <p>{statusCount("Cancelled")} cancelled orders.</p>
              </article>
            </div>
            <article className="admin-panel report-breakdown">
              <div className="panel-title">
                <div>
                  <span className="eyebrow">PAYMENT MIX</span>
                  <h2>Orders by payment method</h2>
                </div>
              </div>
              {["GCash", "Maya", "Cash on Delivery"].map((method) => {
                const count = orders.filter((order) => order.payment_method === method).length;
                return (
                  <div key={method}>
                    <span>{method}</span>
                    <i>
                      <b
                        style={{ width: `${orders.length ? (count / orders.length) * 100 : 0}%` }}
                      />
                    </i>
                    <strong>{count}</strong>
                  </div>
                );
              })}
            </article>
          </DataSection>
        )}

        {!loading && !error && section === "Users" && (
          <PeopleTable title="Registered users" people={[...customers, ...riders]} />
        )}

      </main>
      {notice && (
        <div className="toast" role="status">
          <span>{notice}</span>
          <button onClick={() => setNotice("")} aria-label="Dismiss message">×</button>
        </div>
      )}
    </div>
  );
}

function DataSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section className="admin-data-section">
      <div>
        <span className="eyebrow">DIANE OPERATIONS</span>
        <h2>{title}</h2>
        <p>{count} records</p>
      </div>
      {children}
    </section>
  );
}

function OrderTable({
  orders,
  riders,
  onUpdated,
  onNotice,
  full = false,
}: {
  orders: Order[];
  riders: Profile[];
  onUpdated: () => Promise<void>;
  onNotice: (message: string) => void;
  full?: boolean;
}) {
  return (
    <article className="admin-panel admin-table-panel">
      <div className="panel-title">
        <div>
          <span className="eyebrow">{full ? "ORDER MANAGEMENT" : "LIVE ACTIVITY"}</span>
          <h2>{full ? "All orders" : "Recent orders"}</h2>
        </div>
        <span>{orders.length} records</span>
      </div>
      {orders.length === 0 ? (
        <EmptyState title="No orders found" body="Customer orders will appear here after a successful checkout." />
      ) : <div className="admin-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Customer</th>
              <th>Date</th>
              <th>Total</th>
              <th>Payment</th>
              <th>Status</th>
              <th>Rider</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.id}>
                <td>#{order.id.slice(0, 8).toUpperCase()}</td>
                <td>
                  <strong>{order.full_name}</strong>
                  <span>{order.city}</span>
                </td>
                <td>{philippineDate.format(new Date(order.created_at))}</td>
                <td>{peso.format(order.total)}</td>
                <td>
                  <strong>{order.payment_method}</strong>
                  <span>{order.payment_status}</span>
                </td>
                <td>
                  {order.status === "Delivered" ? (
                    <strong>Delivered by rider</strong>
                  ) : (
                    <select
                      value={order.status}
                      aria-label={`Status for ${order.id}`}
                      onChange={async (event) => {
                        const nextStatus = event.target.value;
                        if (nextStatus === "Out for Delivery" && !order.rider_id) {
                          onNotice("Assign an active rider before dispatching this order.");
                          return;
                        }
                        const result = await updateAdminOrder(order.id, nextStatus);
                        if (result.error || result.data?.success === false) {
                          onNotice(result.error?.message ?? result.data?.message ?? "The order status was not updated.");
                          return;
                        }
                        onNotice(result.data?.message ?? `Order status updated to ${nextStatus}.`);
                        await onUpdated();
                      }}
                    >
                      {["Processing", "Confirmed", "Shipped", "Out for Delivery", "Cancelled"].map((status) => (
                        <option key={status} value={status} disabled={status === "Out for Delivery" && !order.rider_id}>
                          {status}{status === "Out for Delivery" && !order.rider_id ? " (assign rider first)" : ""}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
                <td>
                  {order.status === "Shipped" ? (
                    <select
                      value={order.rider_id ?? ""}
                      aria-label={`Rider for ${order.id}`}
                      onChange={async (event) => {
                        const result = await assignOrderRider(order.id, event.target.value || null);
                        if (result.error || !result.data) {
                          onNotice(result.error?.message ?? "The rider assignment was not saved. Check that the order is still Shipped.");
                          return;
                        }
                        onNotice("Rider assignment saved.");
                        await onUpdated();
                      }}
                    >
                      <option value="">Unassigned</option>
                      {riders
                        .filter((rider) => rider.active !== false)
                        .map((rider) => (
                          <option value={rider.id} key={rider.id}>
                            {rider.name}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <span>{riders.find((rider) => rider.id === order.rider_id)?.name ?? "—"}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </article>
  );
}

function PeopleTable({ title, people }: { title: string; people: Profile[] }) {
  return (
    <DataSection title={title} count={people.length}>
      <article className="admin-panel admin-table-panel">
        <div className="admin-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Phone</th>
                <th>Role</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id}>
                  <td>
                    <strong>{person.name}</strong>
                  </td>
                  <td>{person.email}</td>
                  <td>{person.phone || "—"}</td>
                  <td>{person.role}</td>
                  <td>{person.active === false ? "Inactive" : "Active"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </DataSection>
  );
}
