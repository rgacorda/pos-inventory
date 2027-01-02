"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArchivePanel } from "@/components/review/archive-panel";
import { DuplicatesPanel } from "@/components/review/duplicates-panel";
import { EditsPanel } from "@/components/review/edits-panel";
import { ProblemsPanel } from "@/components/review/problems-panel";
import { ShortagesPanel } from "@/components/review/shortages-panel";
import { apiClient, type DuplicateProducts } from "@/lib/api-client";
import { keepPlaces } from "@/lib/duplicate-places";
import { ERROR_MESSAGES, showErrorFromException } from "@/lib/toast-utils";

const SECTIONS = [
  "shortages",
  "problems",
  "duplicates",
  "edited",
  "archive",
] as const;
type Section = (typeof SECTIONS)[number];

function sectionFromLocation(): Section {
  if (typeof window === "undefined") return "shortages";
  const requested = new URLSearchParams(window.location.search).get("section");
  return SECTIONS.includes(requested as Section)
    ? (requested as Section)
    : "shortages";
}

export default function ReviewPage() {
  const router = useRouter();
  const [role, setRole] = useState<string | null>(null);
  const [pendingShortages, setPendingShortages] = useState(0);
  const [duplicates, setDuplicates] = useState<DuplicateProducts | null>(null);
  const [duplicatesFailed, setDuplicatesFailed] = useState(false);
  const [section, setSection] = useState<Section>("shortages");

  useEffect(() => {
    setSection(sectionFromLocation());
    try {
      const user = JSON.parse(localStorage.getItem("user") || "null");
      if (!user || user.role === "CASHIER") {
        router.replace(user ? "/variance" : "/products");
        return;
      }
      setRole(user.role);
    } catch {
      router.replace("/");
    }
  }, [router]);

  const loadPending = useCallback(() => {
    apiClient
      .getPendingShortageCount()
      .then(setPendingShortages)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (role) loadPending();
  }, [role, loadPending]);

  // Loaded here, so the tab shows how many there are before it is opened.
  const loadDuplicates = useCallback(
    () =>
      apiClient
        .getDuplicateProducts()
        .then((found) => {
          setDuplicates((before) => keepPlaces(before, found));
          setDuplicatesFailed(false);
        })
        .catch((error) => {
          setDuplicatesFailed(true);
          showErrorFromException(
            error,
            ERROR_MESSAGES.LOAD_FAILED("possible duplicates"),
          );
        }),
    [],
  );

  useEffect(() => {
    if (role === "ADMIN") loadDuplicates();
  }, [role, loadDuplicates]);

  /**
   * An edit never takes products off the Duplicates list, even when they no
   * longer look alike. "Not duplicates" does that.
   */
  async function keepListed(productId: string) {
    const group = duplicates?.groups.find(({ products }) =>
      products.some(({ id }) => id === productId),
    );
    if (group) {
      await apiClient.keepDuplicatesTogether(group.products.map(({ id }) => id));
    }
  }

  if (!role) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  const isAdmin = role === "ADMIN";
  // Managers review shortages. Everything else is admin only.
  const active = isAdmin ? section : "shortages";

  return (
    <div className="px-4 lg:px-6 space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold">Review</h1>
        <p className="text-muted-foreground mt-1">
          {isAdmin
            ? "Stock shortages, profit problems, possible duplicate products, records that were edited, and anything archived."
            : "Sales that took more than the recorded stock."}
        </p>
      </div>

      <Tabs
        value={active}
        onValueChange={(value) => {
          const next = value as Section;
          setSection(next);
          // A product may have been restored from the archive since.
          if (next === "duplicates") loadDuplicates();
          router.replace(`/review?section=${next}`);
        }}
      >
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="shortages">
              Shortages
              {pendingShortages > 0 ? (
                <Badge variant="destructive">{pendingShortages}</Badge>
              ) : null}
            </TabsTrigger>
            {isAdmin ? <TabsTrigger value="problems">Problems</TabsTrigger> : null}
            {isAdmin ? (
              <TabsTrigger value="duplicates">
                Duplicates
                {duplicates && duplicates.groups.length > 0 ? (
                  <Badge variant="secondary">{duplicates.groups.length}</Badge>
                ) : null}
              </TabsTrigger>
            ) : null}
            {isAdmin ? <TabsTrigger value="edited">Edited</TabsTrigger> : null}
            {isAdmin ? <TabsTrigger value="archive">Archive</TabsTrigger> : null}
          </TabsList>
        </div>
        <TabsContent value="shortages" className="pt-4">
          {active === "shortages" ? (
            <ShortagesPanel isAdmin={isAdmin} onChanged={loadPending} />
          ) : null}
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="problems" className="pt-4">
            {active === "problems" ? <ProblemsPanel /> : null}
          </TabsContent>
        ) : null}
        {isAdmin ? (
          <TabsContent value="duplicates" className="pt-4">
            {active === "duplicates" ? (
              <DuplicatesPanel
                duplicates={duplicates}
                failed={duplicatesFailed}
                onEdited={keepListed}
                onReload={loadDuplicates}
              />
            ) : null}
          </TabsContent>
        ) : null}
        {isAdmin ? (
          <TabsContent value="edited" className="pt-4">
            {active === "edited" ? <EditsPanel onProductSaved={keepListed} /> : null}
          </TabsContent>
        ) : null}
        {isAdmin ? (
          <TabsContent value="archive" className="pt-4">
            {active === "archive" ? <ArchivePanel /> : null}
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
