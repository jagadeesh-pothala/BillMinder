const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config({ path: '../.env' }); // 4. Loads GEMINI_API_KEY from .env using dotenv

// Initialize db (admin.initializeApp() is assumed to be called in index.js)
const db = admin.firestore();

exports.extractBillFromImage = functions.https.onCall(async (data, context) => {
    // 3. Validates context.auth
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated to extract bill data.');
    }

    // 2. Validates input
    if (!data || !data.imageBase64 || !data.mimeType) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing imageBase64 or mimeType in request.');
    }

    const { imageBase64, mimeType } = data;

    // 13. Log key steps (do not log full base64)
    const kbSize = Math.round(imageBase64.length / 1024);
    functions.logger.info(`Extracting bill image for user ${context.auth.uid}. Size: ${kbSize}KB, Type: ${mimeType}`);

    try {
        // 4. Loads GEMINI_API_KEY
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            throw new Error('GEMINI_API_KEY not found in environment variables.');
        }

        // 5. Initializes Gemini client
        const genAI = new GoogleGenerativeAI(apiKey);
        // Using stable Flash-Lite model ID as requested (fallback to flash if lite isn't available)
        const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

        const imagePart = {
            inlineData: {
                data: imageBase64,
                mimeType: mimeType
            }
        };

        // 6. Prompt instructing exactly 3 fields
        // 7. Instruct Gemini to respond ONLY with raw JSON
        const prompt = `Extract the following details from this bill image:
1. "billName": The vendor, biller name, or description of the bill (e.g. "Electricity Bill", "Internet Bill").
2. "amount": The total amount due, as a raw number. No currency symbols.
3. "dueDate": The due date of the bill in strict "YYYY-MM-DD" format.

Respond ONLY with raw JSON, no markdown formatting, no backticks, no extra text. 
Use this exact JSON shape: { "billName": "...", "amount": 0.00, "dueDate": "YYYY-MM-DD" }.
If a field cannot be confidently read from the image, use null for that field instead of guessing.`;

        // Send to Gemini
        const result = await model.generateContent([prompt, imagePart]);
        let responseText = result.response.text();

        // 8. Parse the Gemini response as JSON. Strip any accidental markdown code fences
        responseText = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();

        let parsedData;
        try {
            parsedData = JSON.parse(responseText);
        } catch (e) {
            functions.logger.error(`Failed to parse Gemini JSON: ${responseText}`);
            throw new functions.https.HttpsError('internal', 'Could not parse bill data from image.');
        }

        let { billName, amount, dueDate } = parsedData;

        // 9. Validate parsed output
        if (amount !== null && amount !== undefined) {
            amount = Number(amount);
            if (isNaN(amount) || amount < 0) {
                amount = null;
            }
        } else {
            amount = null;
        }

        if (dueDate !== null && dueDate !== undefined) {
            const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
            if (!dateRegex.test(dueDate)) {
                dueDate = null;
            }
        } else {
            dueDate = null;
        }

        if (typeof billName !== 'string' || billName.trim() === '') {
            billName = null;
        }

        functions.logger.info(`Successfully extracted bill data for user ${context.auth.uid}.`);

        // 11. Return to the caller — return dueDate as a plain string only.
        // Frontend should convert this to a Firestore Timestamp using the client SDK's
        // Timestamp.fromDate(new Date(dueDateString)) at the point of writing to Firestore.
        return {
            billName,
            amount,
            dueDateString: dueDate,
            success: true
        };

    } catch (error) {
        // 12. Wrap the Gemini API call in try/catch and handle specific errors
        functions.logger.error(`Error in extractBillFromImage: ${error.message}`, error);
        
        // Rethrow HttpsErrors
        if (error instanceof functions.https.HttpsError) {
            throw error;
        }

        // 12. throw clear error on Gemini API failure
        throw new functions.https.HttpsError('internal', 'Failed to process bill image. Please try again or enter details manually.');
    }
});
