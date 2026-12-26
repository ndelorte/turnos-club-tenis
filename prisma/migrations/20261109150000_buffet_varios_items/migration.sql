-- Varios artículos en la misma venta del buffet: los renglones comparten ticketId (aditiva)
ALTER TABLE "BuffetSale" ADD COLUMN "ticketId" TEXT;
CREATE INDEX "BuffetSale_ticketId_idx" ON "BuffetSale"("ticketId");
