-- Categoría opcional de los artículos del buffet (aditiva: los existentes quedan sin categoría).
ALTER TABLE "BuffetItem" ADD COLUMN "category" TEXT;
