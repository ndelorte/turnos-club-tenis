"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Tariffs } from "@/domain/pricing";
import { TariffsEditor } from "./tariffs-editor";
import {
  ClubSection,
  CourtsSection,
  HoursSection,
  PaymentsSection,
  TemplatesSection,
  UsersSection,
  type CourtRow,
  type HoursRow,
  type UserRow,
} from "./config-sections";

export function ConfigTabs({
  tariffs,
  courts,
  hours,
  users,
  settings,
  currentUserId,
}: {
  tariffs: Tariffs;
  courts: CourtRow[];
  hours: HoursRow[];
  users: UserRow[];
  settings: Record<string, string>;
  currentUserId: string;
}) {
  return (
    <div className="grid gap-4">
      <h1 className="text-xl font-bold">Configuración</h1>
      <Tabs defaultValue="tarifas">
        <TabsList>
          <TabsTrigger value="tarifas">Tarifas</TabsTrigger>
          <TabsTrigger value="canchas">Canchas</TabsTrigger>
          <TabsTrigger value="horarios">Horarios</TabsTrigger>
          <TabsTrigger value="cobros">Cobros</TabsTrigger>
          <TabsTrigger value="usuarios">Usuarios</TabsTrigger>
          <TabsTrigger value="plantillas">Plantillas WhatsApp</TabsTrigger>
          <TabsTrigger value="club">Datos del club</TabsTrigger>
        </TabsList>
        <TabsContent value="tarifas">
          <TariffsEditor tariffs={tariffs} />
        </TabsContent>
        <TabsContent value="canchas">
          <CourtsSection courts={courts} />
        </TabsContent>
        <TabsContent value="horarios">
          <HoursSection hours={hours} />
        </TabsContent>
        <TabsContent value="cobros">
          <PaymentsSection settings={settings} />
        </TabsContent>
        <TabsContent value="usuarios">
          <UsersSection users={users} currentUserId={currentUserId} />
        </TabsContent>
        <TabsContent value="plantillas">
          <TemplatesSection settings={settings} />
        </TabsContent>
        <TabsContent value="club">
          <ClubSection settings={settings} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
