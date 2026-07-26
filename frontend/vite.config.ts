import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // GitHub Pages для проекта отдаёт сайт по адресу
  // https://<user>.github.io/Nabla5.8/ — поэтому базовый путь должен
  // совпадать с именем репозитория, иначе все абсолютные пути к статике
  // будут смотреть не туда (это и была причина пропавших картинок).
  // Если репозиторий переименуют или будет свой домен — поменяйте это
  // значение на '/'.
  base: '/Nabla5.8/',
  plugins: [react()],
})
